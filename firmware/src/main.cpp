#include <Arduino.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <WiFiUdp.h>
#include <Preferences.h>
#include <SPI.h>
#include <TFT_eSPI.h>
#include <cJSON.h>
#include <sys/time.h>
#include <time.h>
#include <new>
#include <mbedtls/sha256.h>
#include <freertos/FreeRTOS.h>
#include <freertos/queue.h>
#include <freertos/task.h>
#include "panel_transport.h"
#include "panel_model.h"
#include "build_identity.h"

#ifndef XPANEL_VERSION
#define XPANEL_VERSION "0.1.0"
#endif
#ifdef XPANEL_ST7789
const char* BOARD_NAME="cyd-st7789";
#else
const char* BOARD_NAME="cyd-ili9341";
#endif
const char* PROFILES[]={"radio","team","alerts"};
// XTOC mission-teal / trex palette from its bundled skin styles.
constexpr uint16_t rgb565(uint8_t r,uint8_t g,uint8_t b){return ((r&0xf8)<<8)|((g&0xfc)<<3)|(b>>3);}
constexpr uint16_t BG=rgb565(8,16,15),PANEL=rgb565(16,26,25),INK=rgb565(223,246,240),MUTED=rgb565(157,200,190),LINE=rgb565(45,90,80),ACCENT=rgb565(98,237,216),WARN=rgb565(255,211,122),BAD=rgb565(255,77,79),GREEN=ACCENT;
TFT_eSPI tft;
SPIClass touchSpi(HSPI);
Preferences prefs;
WiFiUDP discovery;
xpanel::Calibration calibration;
xpanel::Point calibrationRaw[3];
const xpanel::Point calibrationTargets[3]={{24,66},{294,66},{160,205}};
struct Config { String ssid,password,hostId,host,ca,token,pairCode; uint16_t port=8114; bool active=false; } cfg;
struct Line { String label,value,tone; };
struct Button { String id,label; bool confirm=false; };
struct Frame { String title="XPANEL",profile="radio"; Line lines[4]; Button buttons[4]; int lineCount=0,buttonCount=0; uint64_t updatedAt=0; bool sourceOnline=false; } frame;
String currentSerialOp,lastTlsError;
int lastHttpStatus=0,lastTlsErrorCode=0;
String deviceId,serialBuffer,resultText="Connect USB to set up",connectionText="Not paired",bootNonce;
uint32_t nextPoll=0,nextDiscover=0,lastFrameMs=0,lastDraw=0,lastWifiAttempt=0,lastEpochWrite=0;
uint64_t actionSequence=0;
uint32_t touchCount=0,downAt=0,lastTouchAt=0;
uint16_t lastRawX=0,lastRawY=0,lastPressure=0;
int lastTouchX=-1,lastTouchY=-1,downX=-1,downY=-1,calibrationStep=0;
bool networkInitialized=false,discoveryBound=false,calibrationMode=false,ignoreCalibrationRelease=false;
bool configured=false,paired=false,linkOnline=false,dirty=true,touchWasDown=false,holdHandled=false,serialOverflow=false;
int networkMode=0,networkPage=0,networkCount=0,keyPage=0;
String networkNames[18],networkPassword,selectedSsid;
bool networkScanPending=false;
struct NetworkRequest {
 uint32_t ticket=0,generation=0,queuedAt=0;bool action=false,internal=false,saved=false;
 uint16_t port=8114;char host[254]={0},ca[6001]={0},token[257]={0},identity[32]={0},body[1024]={0};
};
struct NetworkReply {
 uint32_t ticket=0,generation=0;bool action=false,transportOk=false;
 int httpStatus=0,tlsErrorCode=0;char error[160]={0};char* body=nullptr;size_t length=0;
};
QueueHandle_t networkRequests=nullptr,networkReplies=nullptr;
TaskHandle_t networkTaskHandle=nullptr;
xpanel::TransportGate transport;
NetworkRequest* pendingAction=nullptr;
bool activeRequestAction=false;
uint32_t httpRequestCount=0,uiLoopMaxMs=0,fullScreenClears=0,regionPaints=0;
xpanel::CellCache cells[80];
int paintedView=-1,paintedBodyMode=-1,paintedCalibrationStep=-1,pressedButton=-1,pressedTab=-1;
String downActionId,downProfile;
uint32_t downGeneration=0;

static void discardRequest(NetworkRequest* request) {if(request){memset(request,0,sizeof(*request));delete request;}}
static void invalidateTransport() {
 transport.invalidate();discardRequest(pendingAction);pendingAction=nullptr;nextPoll=millis();
}
static NetworkRequest* snapshotRequest(bool action) {
 NetworkRequest* request=new(std::nothrow) NetworkRequest();if(!request)return nullptr;
 request->generation=transport.generation();request->queuedAt=millis();request->action=action;request->saved=cfg.active;request->port=cfg.port;
 cfg.host.toCharArray(request->host,sizeof(request->host));cfg.ca.toCharArray(request->ca,sizeof(request->ca));
 cfg.token.toCharArray(request->token,sizeof(request->token));deviceId.toCharArray(request->identity,sizeof(request->identity));return request;
}
static bool dispatchRequest(NetworkRequest* request) {
 if(!request||!networkRequests||!networkReplies){discardRequest(request);return false;}
 if(!transport.begin(request->ticket,request->generation)){discardRequest(request);return false;}
 activeRequestAction=request->action;
 if(xQueueSend(networkRequests,&request,0)!=pdTRUE){transport.finish(request->ticket,request->generation);activeRequestAction=false;discardRequest(request);return false;}
 httpRequestCount++;return true;
}
static void performNetworkRequest(const NetworkRequest& request,NetworkReply& reply) {
 // Only this worker owns the TLS client and its local Strings. UI state is never touched.
 if(WiFi.status()!=WL_CONNECTED){strlcpy(reply.error,"Wi-Fi disconnected",sizeof(reply.error));return;}
 WiFiClientSecure client;client.setCACert(request.ca);client.setHandshakeTimeout(5);client.setTimeout(5);
 // Connect explicitly so the actual mbedTLS failure survives HTTPClient's cleanup.
 if(!client.connect(request.host,request.port,5000)){reply.httpStatus=-1;reply.tlsErrorCode=client.lastError(reply.error,sizeof(reply.error));if(!reply.error[0])strlcpy(reply.error,"Trusted connection unavailable",sizeof(reply.error));return;}
 HTTPClient http;http.setTimeout(5000);http.setConnectTimeout(5000);http.setReuse(false);
 String url=String("https://")+request.host+":"+String(request.port)+(request.action?"/device/action":"/device/state");
 if(!http.begin(client,url)){strlcpy(reply.error,"Cannot start trusted connection",sizeof(reply.error));return;}
 http.addHeader("Authorization",String("Bearer ")+request.token);http.addHeader("X-XPanel-Device",request.identity);
 if(request.saved)http.addHeader("X-XPanel-Settings-Saved","1");
 if(request.action){http.addHeader("Content-Type","application/json");reply.httpStatus=http.POST(String(request.body));}
 else reply.httpStatus=http.GET();
 if(reply.httpStatus<=0){reply.tlsErrorCode=client.lastError(reply.error,sizeof(reply.error));if(!reply.error[0])strlcpy(reply.error,"Trusted connection unavailable",sizeof(reply.error));http.end();return;}
 if(http.getSize()<0||http.getSize()>16384){strlcpy(reply.error,"Host response length invalid",sizeof(reply.error));http.end();return;}
 String raw=http.getString();http.end();
 if(raw.length()>16384){strlcpy(reply.error,"Host response too large",sizeof(reply.error));return;}
 reply.length=raw.length();reply.body=static_cast<char*>(malloc(reply.length+1));
 if(!reply.body){strlcpy(reply.error,"Response memory unavailable",sizeof(reply.error));return;}
 memcpy(reply.body,raw.c_str(),reply.length+1);reply.transportOk=reply.httpStatus>=200&&reply.httpStatus<300;
}
static void networkWorker(void*) {
 for(;;){
  NetworkRequest* request=nullptr;if(xQueueReceive(networkRequests,&request,portMAX_DELAY)!=pdTRUE||!request)continue;
  NetworkReply reply;reply.ticket=request->ticket;reply.generation=request->generation;reply.action=request->action;
  performNetworkRequest(*request,reply);discardRequest(request);
  // Ownership of the response buffer moves to the UI queue consumer exactly once.
  if(xQueueSend(networkReplies,&reply,portMAX_DELAY)!=pdTRUE&&reply.body)free(reply.body);
 }
}
static bool startNetworkWorker() {
 networkRequests=xQueueCreate(1,sizeof(NetworkRequest*));networkReplies=xQueueCreate(1,sizeof(NetworkReply));
 if(!networkRequests||!networkReplies)return false;
 return xTaskCreatePinnedToCore(networkWorker,"xpanel-https",12288,nullptr,1,&networkTaskHandle,0)==pdPASS;
}

static cJSON* prop(cJSON* root,const char* key) { return root?cJSON_GetObjectItemCaseSensitive(root,key):nullptr; }
static String str(cJSON* root,const char* key,const String& fallback="") { cJSON* p=prop(root,key); return cJSON_IsString(p)?String(p->valuestring):fallback; }
static double number(cJSON* root,const char* key,double fallback=0) { cJSON* p=prop(root,key); return cJSON_IsNumber(p)?p->valuedouble:fallback; }
static bool flag(cJSON* root,const char* key,bool fallback=false) { cJSON* p=prop(root,key); return cJSON_IsBool(p)?cJSON_IsTrue(p):fallback; }
static void jsonString(cJSON* root,const char* key,const String& s) { cJSON_AddStringToObject(root,key,s.c_str()); }
static void emit(cJSON* root) { if(currentSerialOp.length())jsonString(root,"op",currentSerialOp); char* raw=cJSON_PrintUnformatted(root); if(raw) { Serial.println(raw); cJSON_free(raw); } cJSON_Delete(root); }
static void reply(bool ok,const char* message=nullptr) { cJSON* j=cJSON_CreateObject(); cJSON_AddBoolToObject(j,"ok",ok); if(message)cJSON_AddStringToObject(j,"message",message); emit(j); }
static String fingerprint(const String& value) {
 unsigned char bytes[32];char hex[65];mbedtls_sha256_ret(reinterpret_cast<const unsigned char*>(value.c_str()),value.length(),bytes,0);
 for(size_t i=0;i<32;i++)snprintf(hex+i*2,3,"%02x",bytes[i]);hex[64]=0;return String(hex);
}
static uint64_t epochMs() { timeval tv; gettimeofday(&tv,nullptr); return uint64_t(tv.tv_sec)*1000+tv.tv_usec/1000; }
static void setEpoch(uint64_t seconds) { if(seconds>=1700000000ULL && seconds<=4102444800ULL) { timeval tv={time_t(seconds),0}; settimeofday(&tv,nullptr); } }
static bool saveCalibration() { return prefs.putBytes("cal",&calibration,sizeof(calibration))==sizeof(calibration); }
static bool saveConfig() {
  // Persist only after the pinned host has returned paired:true for this device token.
  cJSON* j=cJSON_CreateObject(); jsonString(j,"ssid",cfg.ssid); jsonString(j,"password",cfg.password);
  jsonString(j,"hostId",cfg.hostId); jsonString(j,"host",cfg.host); jsonString(j,"caPem",cfg.ca);
  jsonString(j,"token",cfg.token); cJSON_AddNumberToObject(j,"port",cfg.port);cJSON_AddNumberToObject(j,"epoch",double(epochMs()/1000));
  char* raw=cJSON_PrintUnformatted(j);bool saved=false;
  if(raw) { const size_t size=strlen(raw);saved=prefs.putString("accepted",raw)==size;cJSON_free(raw); } cJSON_Delete(j);
  if(saved)prefs.putULong64("epoch",epochMs()/1000);cfg.active=saved;return saved;
}
static bool readConfig(cJSON* j,Config& out) {
  if(!cJSON_IsObject(j))return false;
  out.ssid=str(j,"ssid"); out.password=str(j,"password"); out.hostId=str(j,"hostId"); out.host=str(j,"host");
  out.ca=str(j,"caPem"); out.token=str(j,"token"); out.pairCode=str(j,"pairCode");
  double port=number(j,"port",8114);
  String url=str(j,"tlsUrl");
  if(url.length()) {
    if(!url.startsWith("https://"))return false;
    String authority=url.substring(8); int slash=authority.indexOf('/'); if(slash>=0)authority=authority.substring(0,slash);
    int colon=authority.lastIndexOf(':'); if(colon>=0) { port=authority.substring(colon+1).toInt(); authority=authority.substring(0,colon); }
    out.host=authority;
  }
  if(out.ssid.isEmpty()||out.ssid.length()>32||out.password.length()>63||out.hostId.isEmpty()||out.hostId.length()>100||out.host.isEmpty()||out.host.length()>253||out.host.indexOf('/')>=0||out.host.indexOf('@')>=0||out.host.indexOf(' ')>=0||port<1||port>65535||floor(port)!=port||out.ca.indexOf("-----BEGIN CERTIFICATE-----")<0||out.ca.length()>6000||out.token.length()<16||out.token.length()>256||out.pairCode.length()>24)return false;
  out.port=uint16_t(port); return true;
}
static void startWifi() {
  if(!configured)return;
  networkInitialized=WiFi.mode(WIFI_STA); WiFi.setAutoReconnect(true); WiFi.persistent(false);
  if(!networkInitialized){connectionText="Wi-Fi needs attention";dirty=true;return;}
  WiFi.begin(cfg.ssid.c_str(),cfg.password.c_str()); lastWifiAttempt=millis(); connectionText="Joining Wi-Fi"; dirty=true;
}
static uint16_t readXptChannel(uint8_t command) {
  touchSpi.transfer(command); return ((uint16_t(touchSpi.transfer(0))<<8)|touchSpi.transfer(0))>>3;
}
static bool readTouch(uint16_t& x,uint16_t& y) {
  if(digitalRead(36)!=LOW)return false;
  touchSpi.beginTransaction(SPISettings(1800000,MSBFIRST,SPI_MODE0)); digitalWrite(33,LOW);
  uint16_t pressure=readXptChannel(0xB0); lastPressure=pressure;
  uint32_t sx=0,sy=0; for(int i=0;i<6;i++){sx+=readXptChannel(0xD0);sy+=readXptChannel(0x90);}
  readXptChannel(0xD0); digitalWrite(33,HIGH); touchSpi.endTransaction();
  x=sx/6; y=sy/6; lastRawX=x;lastRawY=y;
  return pressure>160&&x>50&&x<4045&&y>50&&y<4045;
}
static String fit(const String& value,int width,int font=2) {
  String out=value; while(out.length()&&tft.textWidth(out,font)>width)out.remove(out.length()-1);
  if(out.length()<value.length()&&out.length()>3){out.remove(out.length()-3);out+="...";} return out;
}
static void textAt(const String& text,int x,int y,int width,uint16_t color=INK,int font=2) {
  tft.setTextColor(color,BG);tft.drawString(fit(text,width,font),x,y,font);
}
static void invalidateCells(int first=0,int last=79){for(int i=first;i<=last;i++)cells[i].invalidate();}
static bool ensureView(int view){
 if(paintedView==view)return false;
 paintedView=view;paintedBodyMode=-1;paintedCalibrationStep=-1;invalidateCells();tft.fillScreen(BG);fullScreenClears++;return true;
}
static void cell(int slot,const String& value,int x,int y,int width,int height,uint16_t color=INK,int font=2,uint16_t background=BG,uint16_t border=0){
 String clipped=fit(value,width-(border?14:0),font);
 if(!cells[slot].update(clipped.c_str(),color,background,border,font))return;
 if(border){tft.fillRoundRect(x,y,width,height,5,background);tft.drawRoundRect(x,y,width,height,5,border);}
 else tft.fillRect(x,y,width,height,background);
 tft.setTextColor(color,background);int left=x+(border?7:0);int top=y+max(0,(height-tft.fontHeight(font))/2);
 tft.drawString(clipped,left,top,font);regionPaints++;
}
static void drawCalibration(){
 ensureView(1);cell(0,"XPANEL TOUCH SETUP",10,4,300,28,ACCENT,2);
 cell(1,"Tap the centre of each target",10,28,300,18,MUTED);
 if(paintedCalibrationStep!=calibrationStep){
  if(paintedCalibrationStep>=0){auto old=calibrationTargets[paintedCalibrationStep];tft.fillRect(old.x-18,old.y-18,37,37,BG);}
  auto point=calibrationTargets[calibrationStep];tft.drawCircle(point.x,point.y,12,ACCENT);tft.drawCircle(point.x,point.y,5,INK);
  tft.drawFastHLine(point.x-17,point.y,34,ACCENT);tft.drawFastVLine(point.x,point.y-17,34,ACCENT);paintedCalibrationStep=calibrationStep;regionPaints++;
 }
 cell(30,cfg.pairCode.length()?"Pair code: "+cfg.pairCode:"Touch setup",8,215,245,24,MUTED);
 cell(31,String(calibrationStep+1)+"/3",278,215,40,24,ACCENT);
}
static const char* keyboardRows[3][4]={
 {"qwertyuiop","asdfghjkl","zxcvbnm","0123456789"},
 {"QWERTYUIOP","ASDFGHJKL","ZXCVBNM","0123456789"},
 {"!@#$%^&*()","-_=+[]{};:","'\"\\|,./?","<>~` "}
};
static void drawNetwork(){
 ensureView(networkMode==1?(networkCount?2:4):3);
 cell(0,networkMode==1?"WI-FI NETWORK":"WI-FI PASSWORD",8,3,304,28,ACCENT);
 if(networkMode==1){
  for(int i=0;i<5;i++){int n=networkPage*5+i;cell(10+i,n<networkCount?networkNames[n]:"",7,38+i*30,306,27,n<networkCount?INK:MUTED,2,PANEL,LINE);}
  cell(20,"< Prev",8,198,90,30,ACCENT,2,PANEL,LINE);cell(21,"Cancel",112,198,95,30,INK,2,PANEL,LINE);cell(22,"Next >",222,198,90,30,ACCENT,2,PANEL,LINE);
  if(networkCount==0)cell(15,networkScanPending?"Scanning...":"No networks found",14,80,290,24,networkScanPending?MUTED:WARN);

 }else{
  cell(1,selectedSsid,8,33,304,22,INK);String mask;for(size_t i=0;i<networkPassword.length();i++)mask+='*';cell(2,"Password: "+mask,8,55,304,22,MUTED);
  for(int row=0;row<4;row++){String keys=keyboardRows[keyPage][row];for(int col=0;col<10;col++)cell(10+row*10+col,col<int(keys.length())?keys.substring(col,col+1):"",col*32+1,81+row*27,30,25,INK,2,PANEL,LINE);}
  cell(60,"ABC",3,194,72,27,ACCENT,2,PANEL,LINE);cell(61,"Del",80,194,72,27,INK,2,PANEL,LINE);cell(62,"Cancel",157,194,81,27,INK,2,PANEL,LINE);cell(63,"Join",243,194,74,27,ACCENT,2,PANEL,ACCENT);
  cell(65,String(networkPassword.length())+" characters",8,219,304,21,MUTED);
 }
}
static bool actionsReady(){return xpanel::canAct(paired,linkOnline,frame.sourceOnline,millis(),lastFrameMs);}
static void drawMain(){
 bool freshView=ensureView(0);
 if(freshView){tft.drawFastHLine(0,24,320,LINE);tft.drawFastHLine(0,211,320,LINE);}
 cell(0,frame.title,8,0,238,24,ACCENT);
 cell(1,linkOnline?"LAN":"WAIT",255,1,60,22,linkOnline?ACCENT:WARN,2,PANEL,linkOnline?LINE:WARN);
 for(int i=0;i<3;i++){auto r=xpanel::tabRect(i);bool active=frame.profile==PROFILES[i],pressed=pressedTab==i;String label=PROFILES[i];label.toUpperCase();cell(2+i,label,r.x+2,r.y+1,r.w-4,r.h-2,pressed?BG:active?ACCENT:MUTED,2,pressed?ACCENT:PANEL,active?ACCENT:LINE);}
 int mode=!configured?0:!paired?1:2;
 if(paintedBodyMode!=mode){if(paintedBodyMode>=0)tft.fillRect(0,51,320,160,BG);invalidateCells(10,29);paintedBodyMode=mode;}
 if(mode==0){
  cell(25,"XTOC / XCOM",10,59,300,34,INK,4);cell(26,"Open Panels to add this display",10,95,300,25,ACCENT);
  cell(27,"Connect this display by USB",10,124,300,25,MUTED);cell(28,deviceId,10,154,300,25,MUTED);
 }else if(mode==1){
  cell(25,"Pairing with your app",10,62,300,28,INK);cell(26,cfg.pairCode.length()?cfg.pairCode:"Connecting...",24,99,280,36,ACCENT,4);
  cell(27,connectionText,10,150,300,28,MUTED);
 }else{
  for(int i=0;i<4;i++){bool present=i<frame.lineCount;uint16_t color=present&&frame.lines[i].tone=="danger"?BAD:present&&frame.lines[i].tone=="warning"?WARN:INK;
   cell(10+i*2,present?frame.lines[i].label:"",8,53+i*20,115,20,MUTED);cell(11+i*2,present?frame.lines[i].value:"",125,53+i*20,187,20,color);}
  for(int i=0;i<4;i++){auto r=xpanel::buttonRect(i);bool present=i<frame.buttonCount,pressed=present&&pressedButton==i,ready=actionsReady();
   cell(20+i,present?frame.buttons[i].label:"",r.x,r.y,r.w,r.h,pressed?BG:ready?INK:MUTED,2,pressed?ACCENT:present?PANEL:BG,present?(ready?ACCENT:LINE):0);}
 }
 String age="";if(paired&&lastFrameMs)age=String((millis()-lastFrameMs)/1000)+"s";
 String footer=resultText;if(!linkOnline&&configured)footer=connectionText;else if(paired&&!calibration.valid)footer="Tap screen to set up touch";
 cell(30,footer,8,213,267,25,linkOnline?MUTED:WARN);cell(31,age,280,213,39,25,MUTED);
}
static void redraw(){if(calibrationMode)drawCalibration();else if(networkMode)drawNetwork();else drawMain();dirty=false;lastDraw=millis();}
static void readFrame(cJSON* state) {
  cJSON* f=prop(state,"frame");if(!cJSON_IsObject(f))return;
  frame.title=str(f,"title","XPANEL");String p=str(state,"profile",frame.profile);if(xpanel::validProfile(p.c_str()))frame.profile=p;
  frame.updatedAt=uint64_t(number(f,"updatedAt",number(state,"updatedAt",0)));
  frame.sourceOnline=flag(state,"sourceOnline",flag(f,"sourceOnline",false));
  frame.lineCount=0;frame.buttonCount=0;
  cJSON* list=prop(f,"lines");cJSON* item=nullptr;
  cJSON_ArrayForEach(item,list){if(frame.lineCount>=4)break;if(!cJSON_IsObject(item))continue;auto& l=frame.lines[frame.lineCount++];l.label=str(item,"label");l.value=str(item,"value");if(l.value.isEmpty()&&cJSON_IsNumber(prop(item,"value")))l.value=String(number(item,"value"));l.tone=str(item,"tone");}
  list=prop(f,"buttons");cJSON_ArrayForEach(item,list){if(frame.buttonCount>=4)break;String id=str(item,"id"),label=str(item,"label");if(!xpanel::validActionId(id.c_str())||label.isEmpty())continue;auto& b=frame.buttons[frame.buttonCount++];b.id=id;b.label=label;b.confirm=flag(item,"confirm",false);}
  lastFrameMs=millis();cJSON* result=prop(state,"lastResult");if(cJSON_IsObject(result))resultText=str(result,"message",str(result,"state","Ready"));else if(frame.sourceOnline)resultText="Ready - hold footer for Wi-Fi";else resultText="Waiting for app data";
}
static void pollState() {
 if(transport.busy()||pendingAction||!configured||WiFi.status()!=WL_CONNECTED)return;
 nextPoll=millis()+1000;
 if(!dispatchRequest(snapshotRequest(false))){connectionText="Network worker needs attention";nextPoll=millis()+3000;dirty=true;}
}
static void applyNetworkReplies() {
 NetworkReply reply;
 while(networkReplies&&xQueueReceive(networkReplies,&reply,0)==pdTRUE){
  bool owned=transport.owns(reply.ticket);bool matching=transport.finish(reply.ticket,reply.generation);
  if(owned)activeRequestAction=false;
  if(!matching){if(reply.body)free(reply.body);continue;}
  lastHttpStatus=reply.httpStatus;lastTlsErrorCode=reply.tlsErrorCode;lastTlsError=reply.error;
  cJSON* data=reply.body?cJSON_ParseWithLength(reply.body,reply.length):nullptr;
  if(reply.action){
   if(reply.transportOk&&flag(data,"ok",false))resultText=str(data,"message",str(data,"state","Accepted"));
   else if(data)resultText=str(data,"message",str(data,"error","Action rejected"));
   else resultText="Outcome unknown - check app";
   nextPoll=millis()+250;
  }else if(!reply.transportOk||!data||!flag(data,"ok",false)||str(data,"panelId",deviceId)!=deviceId){
   linkOnline=false;connectionText=WiFi.status()==WL_CONNECTED?"Finding trusted host":"Wi-Fi reconnecting";nextPoll=millis()+3000;
  }else{
   linkOnline=true;connectionText="LAN connected";setEpoch(uint64_t(number(data,"epoch",epochMs()/1000)));
   bool accepted=flag(data,"paired",false);
   if(accepted){bool first=!paired||!cfg.active;paired=true;cfg.pairCode="";if(first)saveConfig();if(millis()-lastEpochWrite>3600000UL){prefs.putULong64("epoch",epochMs()/1000);lastEpochWrite=millis();}}
   else paired=false;
   readFrame(data);if(accepted&&!cfg.active)resultText="Settings storage needs attention";nextPoll=millis()+1000;
  }
  if(data)cJSON_Delete(data);if(reply.body)free(reply.body);dirty=true;
 }
}
static void dispatchPendingAction() {
 if(!pendingAction||transport.busy())return;
 bool ready=paired&&linkOnline&&WiFi.status()==WL_CONNECTED;
 if(!xpanel::queuedActionFresh(millis(),pendingAction->queuedAt,pendingAction->generation,transport.generation(),ready)||(!pendingAction->internal&&!actionsReady())){
  discardRequest(pendingAction);pendingAction=nullptr;resultText="Action canceled - check connection";dirty=true;return;
 }
 NetworkRequest* request=pendingAction;pendingAction=nullptr;
 resultText=dispatchRequest(request)?"Sending...":"Action could not start";dirty=true;
}
static void sendAction(const String& action,const String& profile,bool internal=false) {
 if(pendingAction||activeRequestAction){resultText="Action in progress";dirty=true;return;}
 if(!internal&&!actionsReady()){resultText="Waiting for fresh app data";dirty=true;return;}
 if(!paired||!linkOnline){resultText="Connect to your paired host";dirty=true;return;}
 if(actionSequence==UINT64_MAX){resultText="Action counter exhausted";dirty=true;return;}
 NetworkRequest* request=snapshotRequest(true);if(!request){resultText="Action memory needs attention";dirty=true;return;}
 ++actionSequence;if(prefs.putULong64("seq",actionSequence)!=sizeof(actionSequence)){discardRequest(request);resultText="Action storage needs attention";dirty=true;return;}
 char sequenceText[24];snprintf(sequenceText,sizeof(sequenceText),"%llu",static_cast<unsigned long long>(actionSequence));
 String id=deviceId+"-"+bootNonce+"-"+sequenceText;
 cJSON* j=cJSON_CreateObject();jsonString(j,"id",id);jsonString(j,"action",action);jsonString(j,"profile",profile);cJSON_AddNumberToObject(j,"createdAt",double(epochMs()));
 char* raw=cJSON_PrintUnformatted(j);
 if(!raw||strlen(raw)>=sizeof(request->body)){if(raw)cJSON_free(raw);cJSON_Delete(j);discardRequest(request);resultText="Action could not be prepared";dirty=true;return;}
 strlcpy(request->body,raw,sizeof(request->body));cJSON_free(raw);cJSON_Delete(j);
 request->internal=internal;pendingAction=request;resultText="Action queued";dirty=true;
 // A deliberate action is dispatched once; failed or uncertain POSTs never retry.
}
static void discoverHost() {
  if(WiFi.status()!=WL_CONNECTED)return;
  nextDiscover=millis()+5000;
  cJSON* j=cJSON_CreateObject();cJSON_AddStringToObject(j,"type","xpanel-discover");jsonString(j,"hostId",cfg.hostId);char* raw=cJSON_PrintUnformatted(j);
  if(raw){IPAddress ip=WiFi.localIP(),mask=WiFi.subnetMask();IPAddress broadcast;for(int i=0;i<4;i++)broadcast[i]=ip[i]|uint8_t(~mask[i]);discovery.beginPacket(broadcast,8115);discovery.write(reinterpret_cast<uint8_t*>(raw),strlen(raw));discovery.endPacket();cJSON_free(raw);}cJSON_Delete(j);
}
static void receiveDiscovery() {
  int size=discovery.parsePacket();if(size<=0)return;if(size>1500){while(discovery.available())discovery.read();return;}
  char raw[1501];int got=discovery.read(raw,1500);raw[got]=0;cJSON* j=cJSON_Parse(raw);
  if(j&&str(j,"type")=="xpanel-host"&&str(j,"hostId")==cfg.hostId) {
    String host=str(j,"host");int port=int(number(j,"port",8114));IPAddress candidate;
    // Discovery suggests an address only. The existing pinned CA still authenticates TLS.
    if(candidate.fromString(host)&&candidate==discovery.remoteIP()&&port>0&&port<65536&&(host!=cfg.host||port!=cfg.port)){invalidateTransport();cfg.host=host;cfg.port=port;nextPoll=millis();}
  }cJSON_Delete(j);
}
static void openNetwork() {
 networkMode=1;networkPage=0;networkCount=0;networkScanPending=true;resultText="Scanning Wi-Fi";dirty=true;
 WiFi.scanNetworks(true,true);
}
static void scanNetworkResults() {
 if(!networkScanPending)return;
 int count=WiFi.scanComplete();if(count==WIFI_SCAN_RUNNING)return;
 networkScanPending=false;networkCount=0;
 for(int i=0;i<count&&networkCount<18;i++){String ssid=WiFi.SSID(i);if(ssid.isEmpty())continue;bool duplicate=false;for(int n=0;n<networkCount;n++)if(networkNames[n]==ssid)duplicate=true;if(!duplicate)networkNames[networkCount++]=ssid;}
 WiFi.scanDelete();dirty=true;
}
static void networkTouch(int x,int y) {
  if(networkMode==1){if(y>=195){if(x<100&&networkPage>0)networkPage--;else if(x>220&&(networkPage+1)*5<networkCount)networkPage++;else if(x>=100&&x<=220)networkMode=0;}
    else if(y>=38&&y<188){int n=networkPage*5+(y-38)/30;if(n<networkCount){selectedSsid=networkNames[n];networkPassword="";networkMode=2;keyPage=0;}}}
  else {if(y>=190&&y<220){if(x<78)keyPage=(keyPage+1)%3;else if(x<155){if(networkPassword.length())networkPassword.remove(networkPassword.length()-1);}else if(x<241)networkMode=0;else {invalidateTransport();cfg.ssid=selectedSsid;cfg.password=networkPassword;cfg.active=false;networkMode=0;configured=!cfg.host.isEmpty();paired=false;linkOnline=false;startWifi();resultText=configured?"Reconnecting to paired host":"Use USB to pair your app";}}
    else if(y>=81&&y<189){int r=(y-81)/27,c=x/32;String keys=keyboardRows[keyPage][r];if(c>=0&&c<int(keys.length())&&networkPassword.length()<63)networkPassword+=keys[c];}}
  dirty=true;
}
static void onTouchRelease(int x,int y,uint32_t held) {
  if(!calibration.valid)return;if(networkMode){networkTouch(x,y);return;}
  if(y>=211&&held>=1500){openNetwork();return;}
  if(!paired)return;
  for(int i=0;i<3;i++)if(xpanel::tabRect(i).contains(x,y)){sendAction("panel.profile",PROFILES[i],true);return;}
  for(int i=0;i<frame.buttonCount;i++)if(xpanel::buttonRect(i).contains(x,y)){
    if(downGeneration!=transport.generation()||downActionId!=frame.buttons[i].id||downProfile!=frame.profile){resultText="Action changed - tap again";dirty=true;return;}
    if(frame.buttons[i].confirm&&held<1000){resultText="Hold this button to confirm";dirty=true;return;}
    sendAction(frame.buttons[i].id,frame.profile);return;
  }
}
static void touchLoop() {
  uint16_t rx=0,ry=0;bool pressed=readTouch(rx,ry);uint32_t now=millis();
  if(pressed){lastTouchAt=now;
    if(calibration.valid){auto point=calibration.map({double(rx),double(ry)});lastTouchX=constrain(int(lround(point.x)),0,319);lastTouchY=constrain(int(lround(point.y)),0,239);}
    if(!touchWasDown){touchWasDown=true;downAt=now;holdHandled=false;touchCount++;
    if(!calibration.valid){
      if(!calibrationMode){calibrationMode=true;ignoreCalibrationRelease=true;calibrationStep=0;dirty=true;return;}
      calibrationRaw[calibrationStep]={double(rx),double(ry)};return;
    }
    auto p=calibration.map({double(rx),double(ry)});downX=constrain(int(lround(p.x)),0,319);downY=constrain(int(lround(p.y)),0,239);lastTouchX=downX;lastTouchY=downY;
    pressedButton=-1;pressedTab=-1;downActionId="";downProfile=frame.profile;downGeneration=transport.generation();
    if(!networkMode&&!calibrationMode){for(int i=0;i<frame.buttonCount;i++)if(xpanel::buttonRect(i).contains(downX,downY)){pressedButton=i;downActionId=frame.buttons[i].id;}
      for(int i=0;i<3;i++)if(xpanel::tabRect(i).contains(downX,downY))pressedTab=i;}
    dirty=true;}}
  else if(touchWasDown&&now-lastTouchAt>90){touchWasDown=false;pressedButton=-1;pressedTab=-1;dirty=true;if(!calibration.valid){if(ignoreCalibrationRelease){ignoreCalibrationRelease=false;return;}calibrationStep++;if(calibrationStep==3){calibrationStep=0;if(calibration.solve(calibrationRaw,calibrationTargets)){calibrationMode=false;resultText=saveCalibration()?"Touch calibrated":"Touch ready; settings need attention";}else resultText="Tap the targets again";}dirty=true;}
    else if(abs(lastTouchX-downX)<=22&&abs(lastTouchY-downY)<=22)onTouchRelease(downX,downY,now-downAt);}
}
static void status(bool info) {
  cJSON* j=cJSON_CreateObject();cJSON_AddBoolToObject(j,"ok",true);cJSON_AddStringToObject(j,"product","xpanel");cJSON_AddStringToObject(j,"version",XPANEL_VERSION);cJSON_AddStringToObject(j,"buildId",XPANEL_BUILD_ID);jsonString(j,"deviceId",deviceId);cJSON_AddStringToObject(j,"board",BOARD_NAME);
  cJSON_AddBoolToObject(j,"settingsSaved",cfg.active);cJSON_AddBoolToObject(j,"ready",cfg.active&&paired&&linkOnline);cJSON_AddBoolToObject(j,"configured",configured);cJSON_AddBoolToObject(j,"paired",paired);cJSON_AddBoolToObject(j,"connected",linkOnline);cJSON_AddBoolToObject(j,"wifiConnected",WiFi.status()==WL_CONNECTED);cJSON_AddBoolToObject(j,"calibrated",calibration.valid);cJSON_AddBoolToObject(j,"calibrationActive",calibrationMode);
  if(!info){jsonString(j,"profile",frame.profile);jsonString(j,"status",connectionText);jsonString(j,"result",resultText);jsonString(j,"ip",WiFi.localIP().toString());cJSON_AddBoolToObject(j,"transportBusy",transport.busy());cJSON_AddBoolToObject(j,"actionQueued",pendingAction!=nullptr);cJSON_AddNumberToObject(j,"transportGeneration",transport.generation());cJSON_AddNumberToObject(j,"httpRequests",httpRequestCount);cJSON_AddNumberToObject(j,"uiLoopMaxMs",uiLoopMaxMs);cJSON_AddNumberToObject(j,"fullScreenClears",fullScreenClears);cJSON_AddNumberToObject(j,"regionPaints",regionPaints);jsonString(j,"host",cfg.host);jsonString(j,"hostId",cfg.hostId);jsonString(j,"caSha256",fingerprint(cfg.ca));jsonString(j,"tokenSha256",fingerprint(cfg.token));cJSON_AddNumberToObject(j,"hostPort",cfg.port);cJSON_AddNumberToObject(j,"tlsErrorCode",lastTlsErrorCode);cJSON_AddNumberToObject(j,"wifiStatus",WiFi.status());cJSON_AddNumberToObject(j,"lastHttpStatus",lastHttpStatus);jsonString(j,"tlsError",lastTlsError);cJSON_AddNumberToObject(j,"freeHeap",ESP.getFreeHeap());cJSON_AddNumberToObject(j,"touchCount",touchCount);cJSON_AddNumberToObject(j,"touchX",lastTouchX);cJSON_AddNumberToObject(j,"touchY",lastTouchY);cJSON_AddNumberToObject(j,"touchRawX",lastRawX);cJSON_AddNumberToObject(j,"touchRawY",lastRawY);cJSON_AddNumberToObject(j,"touchPressure",lastPressure);cJSON_AddNumberToObject(j,"epoch",double(epochMs()/1000));}
  emit(j);
}
static void serialCommand(const String& raw) {
  cJSON* j=cJSON_ParseWithLength(raw.c_str(),raw.length());if(!j){reply(false,"Invalid JSON");return;}String op=str(j,"op");currentSerialOp=op;
  if(op=="info"||op=="status")status(op=="info");
  else if(op=="provision"){
    Config candidate;String requestedId=str(j,"deviceId");if((requestedId.length()&&requestedId!=deviceId)||!readConfig(j,candidate)){reply(false,"Invalid setup parameters");}
    else {invalidateTransport();cfg=candidate;configured=true;paired=false;linkOnline=false;setEpoch(uint64_t(number(j,"epoch",prefs.getULong64("epoch",0))));resultText="Confirm pairing in your app";startWifi();nextPoll=millis()+1000;reply(true,"Setup received; awaiting trusted host pairing");}}
  else if(op=="activate") {nextPoll=millis();if(paired&&cfg.active)reply(true,"Paired and saved");else reply(false,paired?"Settings storage needs attention":"Waiting for trusted host pairing");}
  else if(op=="calibrate"){calibration.valid=false;calibrationMode=true;ignoreCalibrationRelease=false;calibrationStep=0;touchWasDown=false;dirty=true;reply(true,"Tap three targets on the display");}
  else if(op=="reboot"){reply(true,"Restarting");delay(100);ESP.restart();}
  else if(op=="display-test") {paintedView=-1;tft.fillScreen(BG);fullScreenClears++;tft.fillRect(0,0,106,80,TFT_RED);tft.fillRect(107,0,106,80,TFT_GREEN);tft.fillRect(214,0,106,80,TFT_BLUE);textAt("XPANEL display test",8,100,304,INK,4);textAt(BOARD_NAME,8,145,304);textAt("320 x 240",8,176,304);reply(true,"Display test drawn");lastDraw=millis();dirty=false;}
  else reply(false,"Unknown operation");cJSON_Delete(j);currentSerialOp="";
}
static void serialLoop() {
  while(Serial.available()){char c=Serial.read();if(c=='\n'){if(serialOverflow)reply(false,"Request too large");else if(serialBuffer.length())serialCommand(serialBuffer);serialBuffer="";serialOverflow=false;}else if(c!='\r'){if(serialBuffer.length()<12288&&!serialOverflow)serialBuffer+=c;else {serialBuffer="";serialOverflow=true;}}}
}
void setup() {
  Serial.begin(115200);delay(150);char id[32];uint64_t mac=ESP.getEfuseMac();snprintf(id,sizeof(id),"xpanel-%04x%08x",unsigned(mac>>32)&0xffff,unsigned(mac));deviceId=id;
  char nonce[17];snprintf(nonce,sizeof(nonce),"%08x%08x",esp_random(),esp_random());bootNonce=nonce;
  prefs.begin("xpanel",false);actionSequence=prefs.getULong64("seq",0);setEpoch(prefs.getULong64("epoch",0));
  if(prefs.getBytesLength("cal")==sizeof(calibration))prefs.getBytes("cal",&calibration,sizeof(calibration));
  String accepted=prefs.getString("accepted","");if(accepted.length()){cJSON* j=cJSON_Parse(accepted.c_str());configured=readConfig(j,cfg);cfg.active=configured;paired=configured;if(configured)setEpoch(uint64_t(number(j,"epoch",prefs.getULong64("epoch",0))));cJSON_Delete(j);}
  pinMode(4,OUTPUT);pinMode(16,OUTPUT);pinMode(17,OUTPUT);digitalWrite(4,HIGH);digitalWrite(16,HIGH);digitalWrite(17,HIGH);
  pinMode(33,OUTPUT);digitalWrite(33,HIGH);pinMode(36,INPUT);touchSpi.begin(25,39,32,33);
  tft.init();tft.setRotation(1);pinMode(21,OUTPUT);digitalWrite(21,HIGH);tft.setTextDatum(TL_DATUM);
  // ESP32 Arduino initializes lwIP with Wi-Fi. Never open UDP before this.
  networkInitialized=WiFi.mode(WIFI_STA);WiFi.persistent(false);
  if(!startNetworkWorker())connectionText="Network worker needs attention";redraw();if(configured)startWifi();status(true);
}
void loop() {
  uint32_t loopStart=millis();serialLoop();touchLoop();applyNetworkReplies();scanNetworkResults();dispatchPendingAction();uint32_t now=millis();
  const bool discoveryReady=xpanel::canOpenDiscovery(networkInitialized,WiFi.status()==WL_CONNECTED);
  if(discoveryReady&&!discoveryBound)discoveryBound=discovery.begin(8116)==1;
  if(!discoveryReady&&discoveryBound){discovery.stop();discoveryBound=false;}
  if(configured){if(WiFi.status()==WL_CONNECTED){if(int32_t(now-nextPoll)>=0)pollState();if(discoveryBound&&!linkOnline&&int32_t(now-nextDiscover)>=0)discoverHost();if(discoveryBound)receiveDiscovery();}
    else {if(linkOnline){linkOnline=false;dirty=true;}connectionText="Wi-Fi reconnecting";if(now-lastWifiAttempt>=15000)startWifi();}}
  if(dirty||now-lastDraw>=250)redraw();uiLoopMaxMs=max(uiLoopMaxMs,uint32_t(millis()-loopStart));delay(8);
}

