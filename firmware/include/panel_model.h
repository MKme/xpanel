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
inline Rect tabRect(size_t index) { return {int(index)*107,25,index==2?106:107,25}; }
inline bool validProfile(const char* p) { return p && (!strcmp(p,"radio") || !strcmp(p,"team") || !strcmp(p,"alerts")); }
inline bool canAct(bool paired,bool link,bool sourceOnline,uint32_t now,uint32_t lastFrame) {
  return paired && link && sourceOnline && uint32_t(now-lastFrame)<=kFreshMs;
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
