#pragma once
#include <stdint.h>
#include <stddef.h>
#include <string.h>
namespace xpanel {
// Owned exclusively by the UI task. Queue messages carry immutable copies.
class TransportGate {
 uint32_t generation_=1,next_=1,active_=0;
 public:
 uint32_t generation() const { return generation_; }
 bool busy() const { return active_!=0; }
 bool owns(uint32_t ticket) const { return active_!=0&&active_==ticket; }
 void invalidate() { if(++generation_==0)generation_=1; }
 bool begin(uint32_t& ticket,uint32_t& generation) {
  if(busy())return false;
  ticket=next_++;if(next_==0)next_=1;active_=ticket;generation=generation_;return true;
 }
 bool finish(uint32_t ticket,uint32_t generation) {
  if(!active_||active_!=ticket)return false;
  active_=0;return generation==generation_;
 }
};
struct CellCache {
 bool valid=false;char text[128]={0};size_t length=0;uint64_t hash=0;uint16_t fg=0,bg=0,border=0;uint8_t font=0;
 void invalidate(){valid=false;}
 bool update(const char* value,uint16_t foreground,uint16_t background,uint16_t edge,uint8_t face) {
  if(!value)value="";
  const size_t incomingLength=strlen(value);uint64_t incomingHash=14695981039346656037ULL;
  for(size_t i=0;i<incomingLength;i++){incomingHash^=static_cast<unsigned char>(value[i]);incomingHash*=1099511628211ULL;}
  // Preserve a bounded preview plus full-key length/hash, so long identical keys remain cached.
  if(valid&&length==incomingLength&&hash==incomingHash&&!strncmp(text,value,sizeof(text)-1)&&fg==foreground&&bg==background&&border==edge&&font==face)return false;
  length=incomingLength;hash=incomingHash;
  strncpy(text,value,sizeof(text)-1);text[sizeof(text)-1]=0;
  fg=foreground;bg=background;border=edge;font=face;valid=true;return true;
 }
};
inline bool queuedActionFresh(uint32_t now,uint32_t queuedAt,uint32_t generation,uint32_t current,bool connected) {
 return connected&&generation==current&&uint32_t(now-queuedAt)<=10000;
}
}
