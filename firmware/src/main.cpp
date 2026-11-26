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
const char* PROFILES[]={"radio","team","dispatch","alerts","power","navigation","supply"};
String pages[7]={"radio","team","dispatch","alerts","power","navigation","supply"};int pageCount=7;
String profileName,lastUiSettings,lastDisplayTest;bool displayVerified=false;
// XTOC mission-teal / trex palette from its bundled skin styles.
constexpr uint16_t rgb565(uint8_t r,uint8_t g,uint8_t b){return ((r&0xf8)<<8)|((g&0xfc)<<3)|(b>>3);}
uint16_t BG=rgb565(8,16,15),PANEL=rgb565(16,26,25),INK=rgb565(223,246,240),MUTED=rgb565(157,200,190),LINE=rgb565(45,90,80),ACCENT=rgb565(98,237,216);constexpr uint16_t WARN=rgb565(255,211,122),BAD=rgb565(255,77,79);
TFT_eSPI tft;
SPIClass touchSpi(HSPI);
Preferences prefs;
WiFiUDP discovery;
xpanel::Calibration calibration;
xpanel::Point calibrationRaw[3];
const xpanel::Point calibrationTargets[3]={{24,66},{294,66},{160,205}};
struct Config { String ssid,password,hostId,host,ca,token,pairCode; uint16_t port=8114; bool active=false; } cfg;
struct Line { String label,value,tone; };
struct Button { String id,label,color; bool confirm=false; };

struct MapSegment { int16_t x0=0,y0=0,x1=0,y1=0;uint8_t kind=0; };
struct MapMarker { int16_t x=0,y=0;String label; };

struct Frame { String title="XPANEL",profile="radio",baseProfile="radio",layout="standard",frameId,record;
 String metricLabel,metricValue,metricUnit,navLabel,distance,trendLabel;float bearing=0,trend[24]={0},progress=-1;int trendCount=0;bool hasBearing=false,takeover=false;
 String mapKey,mapStatus,mapScale;MapSegment mapSegments[88];MapMarker mapMarkers[8];int mapSegmentCount=0,mapMarkerCount=0,mapScalePixels=40,mapElapsed=-1;int16_t mapTargetX=0,mapTargetY=0,mapPositionX=0,mapPositionY=0;uint64_t mapGpsAt=0;bool hasMap=false,mapHasPosition=false;
 Line lines[4];Button buttons[4];int lineCount=0,buttonCount=0;uint64_t updatedAt=0;bool sourceOnline=false;
} frame;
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
 uint32_t ticket=0,generation=0,queuedAt=0;bool action=false,internal=false,saved=false,verified=false,calibrated=false;
 uint16_t port=8114;char host[254]={0},ca[6001]={0},token[257]={0},identity[32]={0},body[3072]={0},lcd[12]={0},color[5]={0};bool invert=false;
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
String downActionId,downProfile,downFrameId,downRecord;int readingsPage=0;bool navigationMap=true;
String displayOrder="auto",detectedController="unknown",appliedDisplayOrder="bgr";
int8_t displayInvert=-1;bool appliedDisplayInvert=false;
uint8_t lcdId04[4]={0},lcdIdD3[4]={0};uint32_t displayTestUntilMs=0;
uint32_t displayTestSerial=0;
uint32_t downGeneration=0;

static void discardRequest(NetworkRequest* request) {if(request){memset(request,0,sizeof(*request));delete request;}}
static void invalidateTransport() {
 transport.invalidate();discardRequest(pendingAction);pendingAction=nullptr;nextPoll=millis();
}
static NetworkRequest* snapshotRequest(bool action) {
 NetworkRequest* request=new(std::nothrow) NetworkRequest();if(!request)return nullptr;
 request->generation=transport.generation();request->queuedAt=millis();request->action=action;request->saved=cfg.active;request->port=cfg.port;
 cfg.host.toCharArray(request->host,sizeof(request->host));cfg.ca.toCharArray(request->ca,sizeof(request->ca));
 cfg.token.toCharArray(request->token,sizeof(request->token));deviceId.toCharArray(request->identity,sizeof(request->identity));
 detectedController.toCharArray(request->lcd,sizeof(request->lcd));appliedDisplayOrder.toCharArray(request->color,sizeof(request->color));request->invert=appliedDisplayInvert;request->verified=displayVerified;request->calibrated=calibration.valid;return request;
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
 http.addHeader("X-XPanel-LCD",request.lcd);http.addHeader("X-XPanel-Color",request.color);http.addHeader("X-XPanel-Invert",request.invert?"1":"0");
 http.addHeader("X-XPanel-Display-Verified",request.verified?"1":"0");http.addHeader("X-XPanel-Calibrated",request.calibrated?"1":"0");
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
 if(border){tft.fillRect(x,y,width,height,background);tft.drawRect(x,y,width,height,border);}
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
static uint16_t parseColor(const String&,uint16_t);
static void drawBearing(int x,int y,int width,int height){
 String key=frame.hasBearing?String(frame.bearing,1):"none";
 if(!cells[40].update(key.c_str(),ACCENT,BG,LINE,0))return;
 tft.fillRect(x,y,width,height,BG);int cx=x+width/2,cy=y+height/2;
 tft.drawCircle(cx,cy,15,LINE);
 if(frame.hasBearing){float radians=frame.bearing*0.01745329252f;float dx=sinf(radians),dy=-cosf(radians);
  tft.fillTriangle(cx+dx*18,cy+dy*18,cx-dx*9+dy*8,cy-dy*9-dx*8,cx-dx*9-dy*8,cy-dy*9+dx*8,ACCENT);
 }else{tft.setTextColor(MUTED,BG);tft.drawString("?",cx-4,cy-8,2);}regionPaints++;
}
static void drawTrend(int x,int y,int width,int height){
 String key=frame.trendLabel;for(int i=0;i<frame.trendCount;i++)key+=":"+String(frame.trend[i],6);key=fingerprint(key);
 if(!cells[41].update(key.c_str(),ACCENT,BG,LINE,0))return;
 tft.fillRect(x,y,width,height,BG);
 if(frame.trendCount>=2){float low=frame.trend[0],high=low;for(int i=1;i<frame.trendCount;i++){low=min(low,frame.trend[i]);high=max(high,frame.trend[i]);}float range=high-low;if(range<0.001f)range=1;
  int px=x,py=y+height-2-int((frame.trend[0]-low)/range*(height-4));
  for(int i=1;i<frame.trendCount;i++){int nx=x+i*(width-1)/(frame.trendCount-1),ny=y+height-2-int((frame.trend[i]-low)/range*(height-4));tft.drawLine(px,py,nx,ny,ACCENT);px=nx;py=ny;}
 }regionPaints++;
}

static void drawOperationalMap(){
 const int x=8,y=52;bool current=xpanel::mapPositionCurrent(epochMs(),frame.mapGpsAt,linkOnline&&frame.sourceOnline)&&frame.mapStatus=="current";
 String state=frame.mapGpsAt?(current?"GPS":"LAST KNOWN"):"GPS WAITING";
 String key=frame.mapKey+":"+state;
 if(cells[46].update(key.c_str(),ACCENT,BG,LINE,0)){
  tft.fillRect(x,y,304,80,BG);
  tft.setTextColor(MUTED,BG);tft.drawString("OFFLINE VECTORS",x,y,1);tft.drawString("NORTH-UP",x+249,y,1);
  for(int i=0;i<frame.mapSegmentCount;i++){const auto& s=frame.mapSegments[i];tft.drawLine(x+s.x0,y+s.y0,x+s.x1,y+s.y1,s.kind==1?WARN:s.kind==2?LINE:ACCENT);}
  for(int i=0;i<frame.mapMarkerCount;i++){const auto& m=frame.mapMarkers[i];tft.drawCircle(x+m.x,y+m.y,2,MUTED);if(i<2&&m.label.length()) {tft.setTextColor(MUTED,BG);tft.drawString(fit(m.label,66,1),x+constrain(int(m.x)+4,2,235),y+constrain(int(m.y)-8,10,57),1);}}
  tft.drawCircle(x+frame.mapTargetX,y+frame.mapTargetY,5,WARN);tft.drawLine(x+frame.mapTargetX-3,y+frame.mapTargetY,x+frame.mapTargetX+3,y+frame.mapTargetY,WARN);tft.drawLine(x+frame.mapTargetX,y+frame.mapTargetY-3,x+frame.mapTargetX,y+frame.mapTargetY+3,WARN);
  if(frame.mapHasPosition){int px=x+frame.mapPositionX,py=y+frame.mapPositionY;if(current){tft.fillCircle(px,py,4,ACCENT);tft.drawCircle(px,py,6,INK);}else{tft.drawLine(px-4,py-4,px+4,py+4,WARN);tft.drawLine(px-4,py+4,px+4,py-4,WARN);}}
  tft.drawFastHLine(x+244,y+66,frame.mapScalePixels,INK);tft.drawFastVLine(x+244,y+63,4,INK);tft.drawFastVLine(x+244+frame.mapScalePixels,y+63,4,INK);
  invalidateCells(47,48);regionPaints++;
 }
 uint64_t seconds=frame.mapGpsAt?xpanel::observedAgeSeconds(epochMs(),frame.mapGpsAt):0;
 String age=frame.mapGpsAt?(seconds<60?String(unsigned(seconds))+"s":String(unsigned(seconds/60))+"m"):"--";
 String summary=state+" "+age;if(current&&frame.distance.length())summary+="  "+frame.distance;
 if(frame.mapElapsed>=0)summary+="  "+String(frame.mapElapsed/60)+"m";
 cell(47,summary,x,y+69,237,11,current?MUTED:WARN,1);
 cell(48,frame.mapScale,x+244,y+69,60,11,INK,1);
}
static void drawLongReadings(int page){
 for(int row=0;row<2;row++){
  int index=page*2+row,y=52+row*41;bool present=index<frame.lineCount;
  String value=present?frame.lines[index].value:"",first=value,second;
  if(tft.textWidth(first,2)>300){while(first.length()&&tft.textWidth(first,2)>300)first.remove(first.length()-1);int space=first.lastIndexOf(' ');if(space>int(first.length()/2))first=first.substring(0,space);second=value.substring(first.length());second.trim();}
  cell(50+row*3,present?frame.lines[index].label:"",8,y,304,9,MUTED,1);
  cell(51+row*3,first,8,y+9,304,16,INK,2);
  cell(52+row*3,second,8,y+25,304,16,INK,2);
 }
}

static void drawMain(){
 bool freshView=ensureView(0);
 if(freshView){tft.drawFastHLine(0,24,320,LINE);tft.drawFastHLine(0,211,320,LINE);}
 cell(0,frame.title,8,0,238,24,ACCENT);
 cell(1,linkOnline?"LAN":"WAIT",255,1,60,22,linkOnline?ACCENT:WARN,2,PANEL,linkOnline?LINE:WARN);
 for(int i=0;i<2;i++){auto r=xpanel::tabRect(i);bool pressed=pressedTab==i;cell(2+i,i==0?"<":">",r.x,r.y,r.w,r.h,pressed?BG:ACCENT,2,pressed?ACCENT:PANEL,ACCENT);}
 bool appStale=xpanel::appSourceStale(paired,linkOnline,frame.sourceOnline,millis(),lastFrameMs);
 String role=frame.profile;role.toUpperCase();if(frame.takeover)role="! "+role;if(appStale)role="APP STALE / "+role;
 if(frame.layout=="metric")role+=readingsPage?String(" / READ ")+String(readingsPage)+"/2":" / TAP READ";else if(frame.layout=="navigation"&&frame.hasMap)role+=navigationMap?" / MAP":" / DETAIL";
 cell(4,role,54,26,212,23,appStale?WARN:ACCENT,2,PANEL,appStale?WARN:LINE);
 int mode=!configured?0:!paired?1:frame.layout=="navigation"?(frame.hasMap&&navigationMap?5:3):frame.layout=="metric"?(readingsPage?5+readingsPage:4):2;
 if(paintedBodyMode!=mode){if(paintedBodyMode>=0)tft.fillRect(0,51,320,160,BG);invalidateCells(10,59);paintedBodyMode=mode;}
 if(mode==0){
  cell(25,"XTOC / XCOM",10,59,300,34,INK,4);cell(26,"Open Panels to add this display",10,95,300,25,ACCENT);
  cell(27,"Connect this display by USB",10,124,300,25,MUTED);cell(28,deviceId,10,154,300,25,MUTED);
 }else if(mode==1){
  cell(25,"Pairing with your app",10,62,300,28,INK);cell(26,cfg.pairCode.length()?cfg.pairCode:"Connecting...",24,99,280,36,ACCENT,4);cell(27,connectionText,10,150,300,28,MUTED);
 }else{
  bool compact=mode==3||mode==4;
  if(mode==5)drawOperationalMap();else if(mode==6||mode==7)drawLongReadings(mode-6);
  if(mode==3){drawBearing(8,52,52,40);cell(42,frame.navLabel.length()?frame.navLabel:frame.metricLabel,68,52,244,12,MUTED,1);cell(43,frame.distance.length()?frame.distance:frame.metricValue,68,65,244,27,INK,4);}
  else if(mode==4){bool trend=frame.trendCount>=2;cell(42,frame.metricLabel,8,52,304,9,MUTED,1);cell(43,frame.metricValue+(frame.metricUnit.length()?" "+frame.metricUnit:""),8,61,trend?182:304,27,INK,4);if(trend)drawTrend(196,61,116,26);}
  if(mode!=5&&mode!=6&&mode!=7)for(int i=0;i<4;i++){bool present=i<frame.lineCount;uint16_t color=present&&frame.lines[i].tone=="danger"?BAD:present&&frame.lines[i].tone=="warning"?WARN:INK;
   int x=compact?8+(i%2)*156:8,y=compact?88+(i/2)*24:53+i*20;
   cell(10+i*2,present?frame.lines[i].label:"",x,y,compact?148:115,compact?8:20,MUTED,compact?1:2);
   cell(11+i*2,present?frame.lines[i].value:"",compact?x:125,compact?y+8:y,compact?148:187,compact?16:20,color,2);
  }
  for(int i=0;i<4;i++){auto r=xpanel::buttonRect(i);bool present=i<frame.buttonCount,pressed=present&&pressedButton==i,ready=actionsReady()&&(!present||!frame.hasMap||!xpanel::positionAction(frame.buttons[i].id.c_str())||xpanel::mapPositionCurrent(epochMs(),frame.mapGpsAt,linkOnline&&frame.sourceOnline));uint16_t accent=present?parseColor(frame.buttons[i].color,ACCENT):ACCENT;
   cell(20+i,present?frame.buttons[i].label:"",r.x,r.y,r.w,r.h,pressed?BG:ready?INK:MUTED,2,pressed?accent:present?PANEL:BG,present?(ready?accent:LINE):0);
  }
  String progress=frame.progress>=0?String(frame.progress,1):"none";
  if(cells[44].update(progress.c_str(),ACCENT,BG,0,0)){tft.fillRect(8,208,304,3,BG);if(frame.progress>=0)tft.fillRect(8,208,int(304*constrain(frame.progress,0.0f,100.0f)/100),3,ACCENT);regionPaints++;}
 }
 String age="";if(paired&&frame.updatedAt){uint64_t seconds=xpanel::observedAgeSeconds(epochMs(),frame.updatedAt);if(seconds<60)age=String(unsigned(seconds))+"s";else if(seconds<3600)age=String(unsigned(seconds/60))+"m";else age=String(unsigned(seconds/3600))+"h";}
 String footer=resultText;
 auto footerState=xpanel::footerState(configured,paired,linkOnline,frame.sourceOnline,calibration.valid,millis(),lastFrameMs);
 if(footerState==xpanel::FooterState::LinkLost)footer=connectionText;
 else if(footerState==xpanel::FooterState::Calibration)footer="Tap screen to set up touch";
 else if(footerState==xpanel::FooterState::AppStale)footer="APP STALE - "+(age.length()?String("data ")+age+" old":String("source age unknown"));
 cell(30,footer,8,213,267,25,appStale||!linkOnline?WARN:MUTED);cell(31,age,280,213,39,25,appStale?WARN:MUTED);
}
static bool containsId(const uint8_t bytes[4],uint8_t a,uint8_t b){for(int i=0;i<3;i++)if(bytes[i]==a&&bytes[i+1]==b)return true;return false;}
static void probeDisplay(){
 for(int i=0;i<4;i++){lcdId04[i]=tft.readcommand8(0x04,i);lcdIdD3[i]=tft.readcommand8(0xD3,i);}
 if(containsId(lcdIdD3,0x93,0x41)||containsId(lcdId04,0x93,0x41))detectedController="ili9341";
 else if(containsId(lcdId04,0x85,0x52)||containsId(lcdIdD3,0x85,0x52)||containsId(lcdId04,0x77,0x89)||containsId(lcdIdD3,0x77,0x89))detectedController="st7789";
 else detectedController="unknown";
}
static void applyDisplayMode(){
 bool isSt=detectedController=="st7789";
#ifdef XPANEL_ST7789
 const bool compiledSt=true;const uint8_t baseline=TFT_MAD_MX|TFT_MAD_MV;
#else
 const bool compiledSt=false;const uint8_t baseline=TFT_MAD_MV;
#endif
 bool autoSt=detectedController=="unknown"?compiledSt:isSt;
 appliedDisplayOrder=displayOrder=="auto"?(autoSt?"rgb":"bgr"):displayOrder;
 appliedDisplayInvert=displayInvert<0?autoSt:displayInvert!=0;
 tft.writecommand(0x36);tft.writedata(baseline|(appliedDisplayOrder=="bgr"?0x08:0));
 tft.invertDisplay(appliedDisplayInvert);paintedView=-1;dirty=true;
}
static bool validDisplayMode(cJSON* data){
 if(!cJSON_IsObject(data))return false;cJSON* order=prop(data,"colorOrder");cJSON* inv=prop(data,"invert");
 return (!order||(cJSON_IsString(order)&&(String(order->valuestring)=="auto"||String(order->valuestring)=="rgb"||String(order->valuestring)=="bgr")))&&(!inv||cJSON_IsBool(inv)||(cJSON_IsString(inv)&&String(inv->valuestring)=="auto"));
}
static bool setDisplayMode(cJSON* data,bool persist,bool preserveVerified=false){
 if(!validDisplayMode(data))return false;
 String order=str(data,"colorOrder",displayOrder);cJSON* inversion=prop(data,"invert");int8_t inv=displayInvert;
 if(order!="auto"&&order!="rgb"&&order!="bgr")return false;
 if(inversion){if(cJSON_IsBool(inversion))inv=cJSON_IsTrue(inversion)?1:0;else if(cJSON_IsString(inversion)&&String(inversion->valuestring)=="auto")inv=-1;else return false;}
 // AUTO from a new host must retain the visually verified mode of an unreadable LCD.
 xpanel::DisplayMode merged=xpanel::preserveVerifiedAuto({uint8_t(order=="rgb"?1:order=="bgr"?2:0),inv},{uint8_t(displayOrder=="rgb"?1:displayOrder=="bgr"?2:0),displayInvert},preserveVerified&&displayVerified,detectedController=="unknown");
 order=merged.order==1?"rgb":merged.order==2?"bgr":"auto";inv=merged.invert;
 bool changed=order!=displayOrder||inv!=displayInvert;
 displayOrder=order;displayInvert=inv;if(changed)applyDisplayMode();
 if(!persist)return true;
 uint8_t value=order=="rgb"?1:order=="bgr"?2:0;
 bool saved=true;if(prefs.getUChar("lcdOrder",255)!=value)saved=prefs.putUChar("lcdOrder",value)==1;
 if(prefs.getChar("lcdInvert",-2)!=inv)saved=(prefs.putChar("lcdInvert",inv)==1)&&saved;
 bool verify=prop(data,"verified")?flag(data,"verified"):order!="auto"&&inv>=0;
 if(saved&&order!="auto"&&inv>=0){if(prefs.getBool("lcdVerified",!verify)!=verify)saved=(prefs.putBool("lcdVerified",verify)==1)&&saved;displayVerified=saved&&verify;}
 return saved;
}
static uint16_t parseColor(const String& value,uint16_t fallback){
 if(value.length()!=7||value[0]!='#')return fallback;char* end=nullptr;unsigned long rgb=strtoul(value.c_str()+1,&end,16);
 return end&&!*end?rgb565((rgb>>16)&255,(rgb>>8)&255,rgb&255):fallback;
}
static String jsonText(cJSON* value){if(!value)return "";char* raw=cJSON_PrintUnformatted(value);String out=raw?raw:"";if(raw)cJSON_free(raw);return out;}
static void applyUiSettings(cJSON* data,bool persist=true){
 if(!cJSON_IsObject(data))return;String serialized=jsonText(data);if(serialized==lastUiSettings)return;
 cJSON* theme=prop(data,"theme");cJSON* colors=prop(prop(data,"layout"),"colors");
 BG=parseColor(str(theme,"background",str(colors,"background")),rgb565(8,16,15));
 PANEL=parseColor(str(theme,"panel",str(colors,"panel")),rgb565(16,26,25));
 INK=parseColor(str(theme,"text",str(colors,"text")),rgb565(223,246,240));
 MUTED=parseColor(str(theme,"muted",str(colors,"muted")),rgb565(157,200,190));
 LINE=parseColor(str(theme,"border",str(colors,"border")),rgb565(45,90,80));
 ACCENT=parseColor(str(theme,"accent",str(colors,"accent")),rgb565(98,237,216));
 profileName=str(data,"profileName");cJSON* display=prop(data,"display");if(cJSON_IsObject(display))setDisplayMode(display,persist,true);
 lastUiSettings=serialized;if(persist&&serialized.length()<=8192)prefs.putString("panelUi",serialized);
 paintedView=-1;dirty=true;
}
static void applyPages(cJSON* list){
 if(!cJSON_IsArray(list))return;String next[7];int count=0;cJSON* item=nullptr;
 cJSON_ArrayForEach(item,list){if(count==7)break;if(!cJSON_IsString(item)||!xpanel::validProfile(item->valuestring))continue;bool duplicate=false;for(int i=0;i<count;i++)if(next[i]==item->valuestring)duplicate=true;if(!duplicate)next[count++]=item->valuestring;}
 if(!count)return;bool changed=count!=pageCount;for(int i=0;i<count;i++)if(next[i]!=pages[i])changed=true;
 if(changed){pageCount=count;for(int i=0;i<count;i++)pages[i]=next[i];if(jsonText(list).length()<256)prefs.putString("pages",jsonText(list));invalidateCells(2,4);dirty=true;}
}
static void displayStatus(){
 cJSON* data=cJSON_CreateObject();cJSON_AddBoolToObject(data,"ok",true);cJSON_AddStringToObject(data,"board",BOARD_NAME);jsonString(data,"detectedController",detectedController);
 cJSON* id04=cJSON_AddArrayToObject(data,"lcdId04");cJSON* idD3=cJSON_AddArrayToObject(data,"lcdIdD3");
 for(int i=0;i<4;i++){cJSON_AddItemToArray(id04,cJSON_CreateNumber(lcdId04[i]));cJSON_AddItemToArray(idD3,cJSON_CreateNumber(lcdIdD3[i]));}
 cJSON_AddNumberToObject(data,"madctl",tft.readcommand8(0x0B));cJSON_AddNumberToObject(data,"pixelFormat",tft.readcommand8(0x0C));cJSON_AddNumberToObject(data,"powerMode",tft.readcommand8(0x0A));
 jsonString(data,"colorOrder",displayOrder);jsonString(data,"appliedColorOrder",appliedDisplayOrder);cJSON_AddBoolToObject(data,"appliedInvert",appliedDisplayInvert);cJSON_AddBoolToObject(data,"displayVerified",displayVerified);
 if(displayInvert<0)cJSON_AddStringToObject(data,"invert","auto");else cJSON_AddBoolToObject(data,"invert",displayInvert!=0);emit(data);
}
static void drawColorTest(uint32_t holdMs=15000){
 displayTestUntilMs=millis()+holdMs;displayTestSerial++;touchWasDown=false;
 tft.fillScreen(TFT_BLACK);fullScreenClears++;
 tft.fillRect(0,0,106,65,TFT_RED);tft.fillRect(107,0,106,65,TFT_GREEN);tft.fillRect(214,0,106,65,TFT_BLUE);
 tft.setTextColor(TFT_WHITE,TFT_BLACK);tft.drawString("RED       GREEN        BLUE",8,70,2);
 tft.fillRect(8,98,94,42,TFT_BLACK);tft.drawRect(8,98,94,42,TFT_WHITE);tft.fillRect(112,98,94,42,TFT_WHITE);tft.fillRect(216,98,94,42,ACCENT);
 tft.drawString("BLACK     WHITE        TEAL",8,145,2);tft.drawString(BOARD_NAME,8,174,2);tft.drawString(detectedController+" / "+appliedDisplayOrder+(appliedDisplayInvert?" / INV ON":" / INV OFF"),8,198,2);
 paintedView=-1;dirty=true;
}
static void redraw(){
 if(displayTestUntilMs&&int32_t(displayTestUntilMs-millis())>0)return;
 if(displayTestUntilMs){displayTestUntilMs=0;paintedView=-1;}
 if(calibrationMode)drawCalibration();else if(networkMode)drawNetwork();else drawMain();dirty=false;lastDraw=millis();
}
static void readFrame(cJSON* state) {
 cJSON* f=prop(state,"frame");if(!cJSON_IsObject(f))return;
 applyUiSettings(prop(state,"settings"));applyPages(prop(state,"profiles"));
 frame.title=str(f,"title","XPANEL");String p=str(state,"profile",str(f,"profile",frame.profile));if(xpanel::validProfile(p.c_str()))frame.profile=p;
 String base=str(state,"baseProfile",str(f,"baseProfile",frame.profile));if(xpanel::validProfile(base.c_str())){frame.baseProfile=base;if(prefs.getString("profile","")!=base)prefs.putString("profile",base);}
 frame.layout=str(f,"layout","standard");frame.frameId=str(f,"frameId");frame.record=jsonText(prop(f,"record"));frame.takeover=flag(f,"takeover");
 frame.updatedAt=uint64_t(number(f,"updatedAt",number(state,"updatedAt",0)));
 frame.sourceOnline=flag(state,"sourceOnline",flag(f,"sourceOnline",false));
 frame.lineCount=0;frame.buttonCount=0;cJSON* list=prop(f,"lines");cJSON* item=nullptr;
 cJSON_ArrayForEach(item,list){if(frame.lineCount>=4)break;if(!cJSON_IsObject(item))continue;auto& l=frame.lines[frame.lineCount++];l.label=str(item,"label");l.value=str(item,"value");if(l.value.isEmpty()&&cJSON_IsNumber(prop(item,"value")))l.value=String(number(item,"value"));l.tone=str(item,"tone");}
 list=prop(f,"buttons");cJSON_ArrayForEach(item,list){if(frame.buttonCount>=4)break;String id=str(item,"id"),label=str(item,"label");if(!xpanel::validActionId(id.c_str())||label.isEmpty())continue;auto& b=frame.buttons[frame.buttonCount++];b.id=id;b.label=label;b.color=str(item,"color");b.confirm=flag(item,"confirm",false);}
 cJSON* metric=prop(f,"metric");frame.metricLabel=str(metric,"label");frame.metricValue=str(metric,"value");if(cJSON_IsNumber(prop(metric,"value")))frame.metricValue=String(number(metric,"value"));frame.metricUnit=str(metric,"unit");
 cJSON* bearing=prop(f,"bearing");frame.hasBearing=cJSON_IsNumber(prop(bearing,"degrees"));frame.bearing=number(bearing,"degrees");frame.distance=str(bearing,"distance");if(cJSON_IsNumber(prop(bearing,"distance")))frame.distance=String(number(bearing,"distance"));frame.navLabel=str(bearing,"label");
 cJSON* trend=prop(f,"trend");frame.trendLabel=str(trend,"label");frame.trendCount=0;list=prop(trend,"values");cJSON_ArrayForEach(item,list){if(frame.trendCount==24)break;if(cJSON_IsNumber(item)&&isfinite(item->valuedouble))frame.trend[frame.trendCount++]=item->valuedouble;}

 cJSON* map=prop(f,"mapSnippet");frame.hasMap=false;frame.mapHasPosition=false;frame.mapSegmentCount=frame.mapMarkerCount=0;
 if(cJSON_IsObject(map)&&str(map,"source")=="operational-vectors"&&number(map,"width")==304&&number(map,"height")==80&&flag(map,"northUp")&&cJSON_Compare(prop(f,"record"),prop(map,"record"),true)){
  auto point=[](cJSON* p,int16_t& x,int16_t& y){if(!cJSON_IsArray(p)||cJSON_GetArraySize(p)!=2)return false;cJSON* a=cJSON_GetArrayItem(p,0);cJSON* b=cJSON_GetArrayItem(p,1);if(!cJSON_IsNumber(a)||!cJSON_IsNumber(b)||!xpanel::validMapPoint(a->valuedouble,b->valuedouble))return false;x=int16_t(a->valuedouble);y=int16_t(b->valuedouble);return true;};
  frame.hasMap=point(prop(map,"target"),frame.mapTargetX,frame.mapTargetY);frame.mapHasPosition=point(prop(map,"position"),frame.mapPositionX,frame.mapPositionY);frame.mapKey=str(map,"visualRevision");frame.mapStatus=str(map,"status","waiting");frame.mapGpsAt=uint64_t(max(0.0,number(map,"gpsAt")));frame.mapScale=str(prop(map,"scale"),"label");frame.mapScalePixels=constrain(int(number(prop(map,"scale"),"pixels",40)),1,56);frame.mapElapsed=int(number(map,"elapsedSeconds",-1));
  cJSON* segments=prop(map,"segments");cJSON_ArrayForEach(item,segments){if(frame.mapSegmentCount>=88)break;cJSON* p=prop(item,"points");if(!cJSON_IsArray(p)||cJSON_GetArraySize(p)!=4)continue;double v[4];bool valid=true;for(int i=0;i<4;i++){cJSON* n=cJSON_GetArrayItem(p,i);if(!cJSON_IsNumber(n)){valid=false;break;}v[i]=n->valuedouble;}if(!valid||!xpanel::validMapPoint(v[0],v[1])||!xpanel::validMapPoint(v[2],v[3]))continue;auto& segment=frame.mapSegments[frame.mapSegmentCount++];segment.x0=v[0];segment.y0=v[1];segment.x1=v[2];segment.y1=v[3];String kind=str(item,"kind");segment.kind=kind=="track"?1:kind=="area"?2:0;}
  cJSON* markers=prop(map,"markers");cJSON_ArrayForEach(item,markers){if(frame.mapMarkerCount>=8)break;double x=number(item,"x",-1),y=number(item,"y",-1);if(!xpanel::validMapPoint(x,y))continue;auto& marker=frame.mapMarkers[frame.mapMarkerCount++];marker.x=x;marker.y=y;marker.label=str(item,"label");}
 }

 frame.progress=number(prop(f,"progress"),"value",-1);
 lastFrameMs=millis();cJSON* result=prop(state,"lastResult");if(cJSON_IsObject(result))resultText=str(result,"message",str(result,"state","Ready"));else if(frame.sourceOnline)resultText=profileName.length()?profileName:"Ready - hold footer for Wi-Fi";else resultText="Waiting for app data";
 // Only the host's latest matching genuine app result may replace the command journal state.
 cJSON* delivered=prop(state,"actionResult");if(frame.sourceOnline&&cJSON_IsObject(delivered))resultText=str(delivered,"message",str(delivered,"state",resultText));
 cJSON* test=prop(state,"displayTest");String testId=str(test,"id");if(testId.length()&&testId!=lastDisplayTest){lastDisplayTest=testId;drawColorTest(uint32_t(constrain(number(test,"holdSeconds",15),3.0,60.0)*1000));}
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
static void sendAction(const String& action,const String& profile,bool internal=false,const String& frameId="",const String& record="") {
 if(pendingAction||activeRequestAction){resultText="Action in progress";dirty=true;return;}
 if(!internal&&!actionsReady()){resultText="Waiting for fresh app data";dirty=true;return;}
 if(!paired||!linkOnline){resultText="Connect to your paired host";dirty=true;return;}
 if(actionSequence==UINT64_MAX){resultText="Action counter exhausted";dirty=true;return;}
 NetworkRequest* request=snapshotRequest(true);if(!request){resultText="Action memory needs attention";dirty=true;return;}
 ++actionSequence;if(prefs.putULong64("seq",actionSequence)!=sizeof(actionSequence)){discardRequest(request);resultText="Action storage needs attention";dirty=true;return;}
 char sequenceText[24];snprintf(sequenceText,sizeof(sequenceText),"%llu",static_cast<unsigned long long>(actionSequence));
 String id=deviceId+"-"+bootNonce+"-"+sequenceText;
 cJSON* j=cJSON_CreateObject();jsonString(j,"id",id);jsonString(j,"action",action);jsonString(j,"profile",profile);cJSON_AddNumberToObject(j,"createdAt",double(epochMs()));
 if(!internal){jsonString(j,"frameId",frameId);cJSON* recordObject=cJSON_Parse(record.c_str());if(cJSON_IsObject(recordObject))cJSON_AddItemToObject(j,"record",recordObject);else if(recordObject)cJSON_Delete(recordObject);}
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
  for(int i=0;i<2;i++)if(xpanel::tabRect(i).contains(x,y)){int index=0;for(int n=0;n<pageCount;n++)if(pages[n]==frame.baseProfile)index=n;sendAction("panel.profile",pages[xpanel::cyclePage(index,pageCount,i==1)],true);return;}
  if(xpanel::detailTabRect().contains(x,y)){if(frame.layout=="metric")readingsPage=(readingsPage+1)%3;else if(frame.layout=="navigation"&&frame.hasMap)navigationMap=!navigationMap;dirty=true;return;}
  for(int i=0;i<frame.buttonCount;i++)if(xpanel::buttonRect(i).contains(x,y)){
    if(downGeneration!=transport.generation()||downActionId!=frame.buttons[i].id||downProfile!=frame.profile){resultText="Action changed - tap again";dirty=true;return;}
    if(frame.hasMap&&xpanel::positionAction(frame.buttons[i].id.c_str())&&!xpanel::mapPositionCurrent(epochMs(),frame.mapGpsAt,linkOnline&&frame.sourceOnline)){resultText="Wait for current GPS";dirty=true;return;}
    if(frame.buttons[i].confirm&&held<1000){resultText="Hold this button to confirm";dirty=true;return;}
    sendAction(downActionId,downProfile,false,downFrameId,downRecord);return;
  }
}
static void touchLoop() {
  if(displayTestUntilMs&&int32_t(displayTestUntilMs-millis())>0)return;
  uint16_t rx=0,ry=0;bool pressed=readTouch(rx,ry);uint32_t now=millis();
  if(pressed){lastTouchAt=now;
    if(calibration.valid){auto point=calibration.map({double(rx),double(ry)});lastTouchX=constrain(int(lround(point.x)),0,319);lastTouchY=constrain(int(lround(point.y)),0,239);}
    if(!touchWasDown){touchWasDown=true;downAt=now;holdHandled=false;touchCount++;
    if(!calibration.valid){
      if(!calibrationMode){calibrationMode=true;ignoreCalibrationRelease=true;calibrationStep=0;dirty=true;return;}
      calibrationRaw[calibrationStep]={double(rx),double(ry)};return;
    }
    auto p=calibration.map({double(rx),double(ry)});downX=constrain(int(lround(p.x)),0,319);downY=constrain(int(lround(p.y)),0,239);lastTouchX=downX;lastTouchY=downY;
    pressedButton=-1;pressedTab=-1;downActionId="";downProfile=frame.profile;downFrameId=frame.frameId;downRecord=frame.record;downGeneration=transport.generation();
    if(!networkMode&&!calibrationMode){for(int i=0;i<frame.buttonCount;i++)if(xpanel::buttonRect(i).contains(downX,downY)){pressedButton=i;downActionId=frame.buttons[i].id;}
      for(int i=0;i<2;i++)if(xpanel::tabRect(i).contains(downX,downY))pressedTab=i;}
    dirty=true;}}
  else if(touchWasDown&&now-lastTouchAt>90){touchWasDown=false;pressedButton=-1;pressedTab=-1;dirty=true;if(!calibration.valid){if(ignoreCalibrationRelease){ignoreCalibrationRelease=false;return;}calibrationStep++;if(calibrationStep==3){calibrationStep=0;if(calibration.solve(calibrationRaw,calibrationTargets)){calibrationMode=false;resultText=saveCalibration()?"Touch calibrated":"Touch ready; settings need attention";}else resultText="Tap the targets again";}dirty=true;}
    else if(abs(lastTouchX-downX)<=22&&abs(lastTouchY-downY)<=22)onTouchRelease(downX,downY,now-downAt);}
}
static void status(bool info) {
  cJSON* j=cJSON_CreateObject();cJSON_AddBoolToObject(j,"ok",true);cJSON_AddStringToObject(j,"product","xpanel");cJSON_AddStringToObject(j,"version",XPANEL_VERSION);cJSON_AddStringToObject(j,"buildId",XPANEL_BUILD_ID);jsonString(j,"deviceId",deviceId);cJSON_AddStringToObject(j,"board",BOARD_NAME);
  jsonString(j,"detectedController",detectedController);jsonString(j,"displayColorOrder",appliedDisplayOrder);cJSON_AddBoolToObject(j,"displayVerified",displayVerified);cJSON_AddBoolToObject(j,"displayInvert",appliedDisplayInvert);cJSON_AddBoolToObject(j,"settingsSaved",cfg.active);cJSON_AddBoolToObject(j,"ready",cfg.active&&paired&&linkOnline);cJSON_AddBoolToObject(j,"configured",configured);cJSON_AddBoolToObject(j,"paired",paired);cJSON_AddBoolToObject(j,"connected",linkOnline);cJSON_AddBoolToObject(j,"wifiConnected",WiFi.status()==WL_CONNECTED);cJSON_AddBoolToObject(j,"calibrated",calibration.valid);cJSON_AddBoolToObject(j,"calibrationActive",calibrationMode);
  if(!info){jsonString(j,"profile",frame.profile);jsonString(j,"baseProfile",frame.baseProfile);jsonString(j,"profileName",profileName);jsonString(j,"frameId",frame.frameId);jsonString(j,"layout",frame.layout);cJSON_AddNumberToObject(j,"pageCount",pageCount);jsonString(j,"status",connectionText);jsonString(j,"result",resultText);jsonString(j,"ip",WiFi.localIP().toString());cJSON_AddBoolToObject(j,"transportBusy",transport.busy());cJSON_AddBoolToObject(j,"actionQueued",pendingAction!=nullptr);cJSON_AddNumberToObject(j,"transportGeneration",transport.generation());cJSON_AddNumberToObject(j,"httpRequests",httpRequestCount);cJSON_AddNumberToObject(j,"uiLoopMaxMs",uiLoopMaxMs);cJSON_AddNumberToObject(j,"fullScreenClears",fullScreenClears);cJSON_AddNumberToObject(j,"regionPaints",regionPaints);jsonString(j,"host",cfg.host);jsonString(j,"hostId",cfg.hostId);jsonString(j,"caSha256",fingerprint(cfg.ca));jsonString(j,"tokenSha256",fingerprint(cfg.token));cJSON_AddNumberToObject(j,"hostPort",cfg.port);cJSON_AddNumberToObject(j,"tlsErrorCode",lastTlsErrorCode);cJSON_AddNumberToObject(j,"wifiStatus",WiFi.status());cJSON_AddNumberToObject(j,"lastHttpStatus",lastHttpStatus);jsonString(j,"tlsError",lastTlsError);cJSON_AddNumberToObject(j,"freeHeap",ESP.getFreeHeap());cJSON_AddNumberToObject(j,"touchCount",touchCount);cJSON_AddNumberToObject(j,"touchX",lastTouchX);cJSON_AddNumberToObject(j,"touchY",lastTouchY);cJSON_AddNumberToObject(j,"touchRawX",lastRawX);cJSON_AddNumberToObject(j,"touchRawY",lastRawY);cJSON_AddNumberToObject(j,"touchPressure",lastPressure);cJSON_AddNumberToObject(j,"epoch",double(epochMs()/1000));}
  emit(j);
}
static void serialCommand(const String& raw) {
  cJSON* j=cJSON_ParseWithLength(raw.c_str(),raw.length());if(!j){reply(false,"Invalid JSON");return;}String op=str(j,"op");currentSerialOp=op;
  if(op=="info"||op=="status")status(op=="info");
  else if(op=="provision"){
    Config candidate;String requestedId=str(j,"deviceId");if((requestedId.length()&&requestedId!=deviceId)||!readConfig(j,candidate)||(prop(j,"display")&&!validDisplayMode(prop(j,"display")))){reply(false,"Invalid setup parameters");}
    else {invalidateTransport();cfg=candidate;if(cJSON_IsObject(prop(j,"display")))setDisplayMode(prop(j,"display"),true,true);configured=true;paired=false;linkOnline=false;setEpoch(uint64_t(number(j,"epoch",prefs.getULong64("epoch",0))));resultText="Confirm pairing in your app";startWifi();nextPoll=millis()+1000;reply(true,"Setup received; awaiting trusted host pairing");}}
  else if(op=="activate") {nextPoll=millis();if(paired&&cfg.active)reply(true,"Paired and saved");else reply(false,paired?"Settings storage needs attention":"Waiting for trusted host pairing");}
  else if(op=="calibrate"){calibration.valid=false;calibrationMode=true;ignoreCalibrationRelease=false;calibrationStep=0;touchWasDown=false;dirty=true;reply(true,"Tap three targets on the display");}
  else if(op=="reboot"){reply(true,"Restarting");delay(100);ESP.restart();}
  else if(op=="display-status"){probeDisplay();displayStatus();}
  else if(op=="display-mode"){if(setDisplayMode(j,flag(j,"persist",true)))displayStatus();else reply(false,"Invalid display mode or settings could not be saved");}
  else if(op=="display-test"){drawColorTest(uint32_t(constrain(number(j,"holdSeconds",15),3.0,60.0)*1000));reply(true,"RGB, black, white and teal test shown");}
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
  tft.init();tft.setRotation(1);probeDisplay();uint8_t savedOrder=prefs.getUChar("lcdOrder",0);displayOrder=savedOrder==1?"rgb":savedOrder==2?"bgr":"auto";displayInvert=prefs.getChar("lcdInvert",-1);displayVerified=prefs.getBool("lcdVerified",savedOrder>0&&displayInvert>=0);applyDisplayMode();
  String savedUi=prefs.getString("panelUi","");cJSON* ui=cJSON_Parse(savedUi.c_str());applyUiSettings(ui,false);cJSON_Delete(ui);
  String savedPages=prefs.getString("pages","");cJSON* pageList=cJSON_Parse(savedPages.c_str());applyPages(pageList);cJSON_Delete(pageList);
  String savedProfile=prefs.getString("profile","radio");if(xpanel::validProfile(savedProfile.c_str()))frame.profile=frame.baseProfile=savedProfile;pinMode(21,OUTPUT);digitalWrite(21,HIGH);tft.setTextDatum(TL_DATUM);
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

