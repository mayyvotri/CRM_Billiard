// Shader kính lỏng: bẻ cong + tách màu ở mép thẻ, sóng nước lan từ điểm chạm
export const MAX_CARDS = 40
export const FRAGMENT = `#version 300 es
precision highp float;uniform sampler2D T;uniform vec2 V,I,M;uniform vec4 R[40];uniform vec2 A[40];uniform int n,m;uniform float D,Z;uniform vec4 W[12];out vec4 o;
vec2 uv(vec2 p){float s=max(V.x/I.x,V.y/I.y)*Z;return((p-V*.5+M)/s)/I+.5;}
vec3 bg(vec2 p,float l){return textureLod(T,uv(p),l).rgb;}
// mặt nước: xy là độ lệch, z là ánh sáng trên sườn sóng
vec3 water(vec2 p){vec3 r=vec3(0);for(int i=0;i<m;i++){vec2 v=p-W[i].xy;float d=length(v)/D,t=W[i].z,x=620.*t/(1.+.32*t)-d;if(x<-4.)continue;vec2 u=v/max(length(v),1.);
float a=W[i].w*exp(-1.05*t)*smoothstep(-4.,16.,x)*exp(-max(x,0.)*.0085)*smoothstep(0.,10.,d+8.*t)*(1.-smoothstep(2.3,3.,t)),f=.088;
r.xy+=u*sin(x*f)*a*34.*D;r.z+=cos(x*f)*a*(.62+.38*dot(u,normalize(vec2(-.5,-.85))));}return r;}
void main(){vec2 p0=vec2(gl_FragCoord.x,V.y-gl_FragCoord.y);vec3 wt=m>0?water(p0):vec3(0);vec2 p=p0+wt.xy;vec3 c=bg(p,0.);float sh=0.,ins=0.;p=p0+wt.xy*.34;
for(int i=0;i<n;i++){float a=A[i].x,r=A[i].y;vec2 h=R[i].zw*.5,q0=p-R[i].xy-h,q=abs(q0)-h+r;float d=length(max(q,0.))+min(max(q.x,q.y),0.)-r;
if(d>0.){sh=max(sh,a*.42*exp(-d/(13.*D)));continue;}
float e=-d,W=19.*D,k=1.-smoothstep(0.,W,e);vec2 s=sign(q0),g=min(q.x,q.y)>0.?normalize(q)*s:(q.x>q.y?vec2(s.x,0):vec2(0,s.y));
float b=k*k*34.*D*a,ds=.17;float l=mix(4.6,.4,k);
p+=wt.xy*.9;vec3 f=vec3(bg(p+g*b*(1.-ds),l).r,bg(p+g*b,l).g,bg(p+g*b*(1.+ds),l).b);
vec3 dk=min(f*.23+vec3(.036,.031,.029),vec3(.2));f=mix(dk,f*1.02+.03,smoothstep(.25,1.,k));
float rim=1.-smoothstep(0.,1.7*D,abs(e-1.1*D));float li=.5+.5*dot(g,normalize(vec2(-.5,-.85)));f+=rim*(.24+.5*li)*vec3(1.,.93,.84);
c=mix(c,f,a);ins=a;sh=0.;break;}
c*=1.-sh;float w=wt.z;float pk=pow(clamp(w,0.,1.),1.25);c*=1.-.55*clamp(-w,0.,1.);c+=pk*mix(vec3(.86,.82,.76)*(.42+c),vec3(.34,.31,.285),ins);o=vec4(c,1.);}`
