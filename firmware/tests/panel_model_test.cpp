#include "panel_model.h"
#include "panel_transport.h"
#include <cassert>
#include <iostream>
int main() {
 using namespace xpanel;
 TransportGate gate;uint32_t ticket=0,generation=0,other=0,otherGeneration=0;
 assert(gate.begin(ticket,generation));assert(!gate.begin(other,otherGeneration));
 assert(!gate.finish(ticket+1,generation)&&gate.busy());
 gate.invalidate();assert(!gate.finish(ticket,generation)&&!gate.busy());
 assert(gate.begin(other,otherGeneration));assert(!gate.finish(ticket,generation)&&gate.busy());
 assert(gate.finish(other,otherGeneration)&&!gate.busy());assert(!gate.finish(other,otherGeneration));
 assert(queuedActionFresh(5000,1000,2,2,true));assert(!queuedActionFresh(12000,1000,2,2,true));
 assert(!queuedActionFresh(2000,1000,1,2,true));assert(!queuedActionFresh(2000,1000,2,2,false));
 assert(queuedActionFresh(20,UINT32_MAX-20,2,2,true));
 CellCache cell;assert(cell.update("Connected",1,2,3,2));
 for(int i=0;i<100;i++)assert(!cell.update("Connected",1,2,3,2));
 assert(cell.update("WAIT",1,2,3,2));assert(cell.update("WAIT",4,2,3,2));
 cell.invalidate();assert(cell.update("WAIT",4,2,3,2));
 char longKey[513];memset(longKey,'x',512);longKey[512]=0;assert(cell.update(longKey,4,2,3,2));
 for(int i=0;i<100;i++)assert(!cell.update(longKey,4,2,3,2));
 longKey[510]='y';assert(cell.update(longKey,4,2,3,2));assert(!cell.update(longKey,4,2,3,2));
 assert(!canOpenDiscovery(false,false));assert(!canOpenDiscovery(false,true));assert(!canOpenDiscovery(true,false));assert(canOpenDiscovery(true,true));
 assert(validProfile("radio")&&validProfile("team")&&validProfile("alerts"));
 assert(!validProfile("admin")&&!validProfile(nullptr));
 assert(canAct(true,true,true,16000,1000));
 assert(!canAct(true,true,true,16001,1000));
 assert(!canAct(false,true,true,1,1));
 assert(!canAct(true,false,true,1,1));
 assert(!canAct(true,true,false,1,1));
 assert(canAct(true,true,true,20,UINT32_MAX-20));
 for(size_t i=0;i<4;i++) {
   const auto r=buttonRect(i); assert(r.contains(r.x,r.y)); assert(!r.contains(r.x+r.w,r.y));
   assert(r.x>=0&&r.x+r.w<=320&&r.y>=50&&r.y+r.h<=216);
   for(size_t j=i+1;j<4;j++) { const auto q=buttonRect(j); assert(!r.contains(q.x,q.y)); }
 }
 assert(tabRect(0).contains(2,26)&&!tabRect(0).contains(48,26));
 assert(tabRect(1).contains(317,48)&&!tabRect(1).contains(318,49));
 assert(!tabRect(0).contains(100,30)&&!tabRect(1).contains(100,30));
 assert(cyclePage(0,7,false)==6&&cyclePage(6,7,true)==0&&cyclePage(2,7,true)==3);
 assert(cyclePage(0,1,true)==0&&cyclePage(0,0,false)==0);
 assert(observedAgeSeconds(250000,100000)==150);assert(observedAgeSeconds(50,100)==0);assert(observedAgeSeconds(100,0)==0);
 for(const char* role:{"radio","team","dispatch","alerts","power","navigation","supply"})assert(validProfile(role));
 auto kept=preserveVerifiedAuto({0,-1},{1,1},true,true);assert(kept.order==1&&kept.invert==1);
 auto explicitMode=preserveVerifiedAuto({2,0},{1,1},true,true);assert(explicitMode.order==2&&explicitMode.invert==0);
 auto recognized=preserveVerifiedAuto({0,-1},{1,1},true,false);assert(recognized.order==0&&recognized.invert==-1);
 auto factory=preserveVerifiedAuto({0,-1},{0,-1},false,true);assert(factory.order==0&&factory.invert==-1);
 assert(validMapPoint(0,0)&&validMapPoint(303,79));assert(!validMapPoint(304,79)&&!validMapPoint(2,80)&&!validMapPoint(-1,2)&&!validMapPoint(NAN,2));
 assert(mapPositionCurrent(100000,100000,true));assert(mapPositionCurrent(100000,40000,true));assert(!mapPositionCurrent(100000,39999,true));assert(!mapPositionCurrent(100000,100001,true));assert(!mapPositionCurrent(100000,0,true));assert(!mapPositionCurrent(100000,90000,false));
 const auto map=mapRect();assert(map.w==304&&map.h==80&&map.y+map.h<=buttonRect(0).y);const auto detail=detailTabRect();for(size_t i=0;i<4;i++)assert(!detail.contains(buttonRect(i).x,buttonRect(i).y));
 assert(positionAction("navigation.arrived:checkpoint")&&positionAction("navigation.start:checkpoint")&&!positionAction("navigation.next:checkpoint"));
 assert(!appSourceStale(false,true,false,1000,1000));assert(!appSourceStale(true,false,false,1000,1000));
 assert(appSourceStale(true,true,false,1000,1000));assert(!appSourceStale(true,true,true,16000,1000));assert(appSourceStale(true,true,true,16001,1000));
 assert(footerState(true,true,true,false,true,1000,1000)==FooterState::AppStale);
 assert(footerState(true,true,true,true,true,16001,1000)==FooterState::AppStale);
 assert(footerState(true,true,true,true,true,16001,16001)==FooterState::Result);
 assert(footerState(true,true,false,false,true,1000,1000)==FooterState::LinkLost);
 assert(footerState(true,true,true,false,false,1000,1000)==FooterState::Calibration);
 assert(!appSourceStale(true,true,true,20,UINT32_MAX-20));assert(appSourceStale(true,true,true,16001,UINT32_MAX-20));
 Calibration cal;
 const Point raw[3]={{3500,500},{400,850},{1900,3450}};
 const Point screen[3]={{24,66},{294,66},{160,205}};
 assert(cal.solve(raw,screen));
 for(int i=0;i<3;i++) { auto mapped=cal.map(raw[i]); assert(fabs(mapped.x-screen[i].x)<0.001); assert(fabs(mapped.y-screen[i].y)<0.001); }
 const Point degenerate[3]={{1,1},{2,2},{3,3}}; assert(!cal.solve(degenerate,screen));
 assert(validActionId("send:check-in")&&validActionId("panel.profile"));
 assert(!validActionId("")&&!validActionId("../escape")&&!validActionId("send\nother")&&!validActionId(nullptr));
 std::cout << "PASS: calibration, hit regions, freshness/wraparound, profile and action guards\n";
}
