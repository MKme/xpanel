#pragma once
#include <stdint.h>
#include <stddef.h>
#include <math.h>
#include <string.h>
namespace xpanel {
constexpr uint32_t kFreshMs = 15000;
inline bool canOpenDiscovery(bool networkInitialized,bool wifiConnected) { return networkInitialized && wifiConnected; }
struct Rect { int x,y,w,h; bool contains(int px,int py) const { return px>=x && py>=y && px<x+w && py<y+h; } };
inline Rect buttonRect(size_t index) { return {8+int(index%2)*156,136+int(index/2)*36,148,32}; }
inline Rect tabRect(size_t index) { return {index==0?2:272,26,46,23}; }
inline bool positionAction(const char* id) { return id&&(!strncmp(id,"navigation.arrive",17)||!strncmp(id,"navigation.start",16)); }
inline Rect detailTabRect() { return {54,26,212,23}; }
inline Rect mapRect() { return {8,52,304,80}; }
inline bool validMapPoint(double x,double y) { return isfinite(x)&&isfinite(y)&&x>=0&&x<304&&y>=0&&y<80; }
inline bool mapPositionCurrent(uint64_t now,uint64_t at,bool sourceOnline) { return sourceOnline&&at>0&&now>=at&&now-at<=60000; }
inline size_t cyclePage(size_t current,size_t count,bool next) { return count?(next?(current+1)%count:(current+count-1)%count):0; }
inline uint64_t observedAgeSeconds(uint64_t now,uint64_t observed) { return observed&&now>=observed?(now-observed)/1000:0; }
inline bool validProfile(const char* p) { return p && (!strcmp(p,"radio") || !strcmp(p,"team") || !strcmp(p,"alerts") || !strcmp(p,"dispatch") || !strcmp(p,"power") || !strcmp(p,"navigation") || !strcmp(p,"supply")); }
inline bool canAct(bool paired,bool link,bool sourceOnline,uint32_t now,uint32_t lastFrame) {
  return paired && link && sourceOnline && uint32_t(now-lastFrame)<=kFreshMs;
}
inline bool appSourceStale(bool paired,bool link,bool sourceOnline,uint32_t now,uint32_t lastFrame) {
  return paired && link && (!sourceOnline || uint32_t(now-lastFrame)>kFreshMs);
}
enum class FooterState { Result, LinkLost, Calibration, AppStale };
inline FooterState footerState(bool configured,bool paired,bool link,bool sourceOnline,bool calibrated,uint32_t now,uint32_t lastFrame) {
  if(configured&&!link)return FooterState::LinkLost;
  if(paired&&!calibrated)return FooterState::Calibration;
  if(appSourceStale(paired,link,sourceOnline,now,lastFrame))return FooterState::AppStale;
  return FooterState::Result;
}
struct DisplayMode { uint8_t order; int8_t invert; };
inline DisplayMode preserveVerifiedAuto(DisplayMode requested,DisplayMode saved,bool verified,bool controllerUnknown) {
 if(verified&&controllerUnknown){if(requested.order==0)requested.order=saved.order;if(requested.invert<0)requested.invert=saved.invert;}
 return requested;
}
struct Point { double x,y; };
struct Calibration {
  double a=1,b=0,c=0,d=0,e=1,f=0;
  bool valid=false;
  bool solve(const Point raw[3],const Point screen[3]) {
    const double det=raw[0].x*(raw[1].y-raw[2].y)+raw[1].x*(raw[2].y-raw[0].y)+raw[2].x*(raw[0].y-raw[1].y);
    if (!isfinite(det) || fabs(det)<10000) { valid=false; return false; }
    const auto coeff=[&](double z0,double z1,double z2,double& x,double& y,double& z) {
      x=(z0*(raw[1].y-raw[2].y)+z1*(raw[2].y-raw[0].y)+z2*(raw[0].y-raw[1].y))/det;
      y=(z0*(raw[2].x-raw[1].x)+z1*(raw[0].x-raw[2].x)+z2*(raw[1].x-raw[0].x))/det;
      z=(z0*(raw[1].x*raw[2].y-raw[2].x*raw[1].y)+z1*(raw[2].x*raw[0].y-raw[0].x*raw[2].y)+z2*(raw[0].x*raw[1].y-raw[1].x*raw[0].y))/det;
    };
    coeff(screen[0].x,screen[1].x,screen[2].x,a,b,c);
    coeff(screen[0].y,screen[1].y,screen[2].y,d,e,f);
    valid=isfinite(a)&&isfinite(b)&&isfinite(c)&&isfinite(d)&&isfinite(e)&&isfinite(f);
    return valid;
  }
  Point map(Point raw) const { return {a*raw.x+b*raw.y+c,d*raw.x+e*raw.y+f}; }
};
inline bool validActionId(const char* value) {
  if (!value || !*value || strlen(value)>80) return false;
  for (const char* p=value;*p;p++) if (!((*p>='a'&&*p<='z')||(*p>='A'&&*p<='Z')||(*p>='0'&&*p<='9')||*p=='.'||*p=='_'||*p==':'||*p=='-')) return false;
  return true;
}
}
