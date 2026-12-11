/**
 * The stage shader. Each pixel is a camera ray into the scanned scene: the
 * photo supplies colour, the depth map supplies where that colour is in space,
 * and the ball and cup are ray-traced between the two. That is what makes the
 * ball roll behind mugs and throw a shadow that climbs over them.
 */
export const VERT = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = vec2(aPos.x * 0.5 + 0.5, 0.5 - aPos.y * 0.5);
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

export const FRAG = `#version 300 es
precision highp float;
precision highp int;
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uPhoto;
uniform sampler2D uGeo;     // r: depth along camera axis, g: height above table
uniform sampler2D uMap;     // active perception lens
uniform vec2 uTan;          // half-extent of the view at unit depth
uniform float uPixel;       // width of one screen pixel at unit depth
uniform vec3 uUp;           // table normal
uniform float uPlane;       // table plane: dot(uUp, P) = uPlane
uniform vec3 uLight;        // toward the light
uniform vec4 uBall;         // centre, radius (0 hides it)
uniform mat3 uSpin;         // ball orientation in camera space
uniform vec2 uBallUv;       // where the ball touches down, in the photo
uniform vec4 uCup;          // rim centre, radius (0 hides it)
uniform float uCupDepth;
uniform float uCupHeight;   // rim height above the table
uniform float uSunk;        // 1 while the ball is below the rim
uniform float uBallAlpha;
uniform vec3 uLens;         // x: on, y: opacity, z: split position
uniform float uCupGlow;

const float TAU = 6.28318530718;
const float PHI = 1.61803398875;

vec3 toLinear(vec3 c) { return pow(c, vec3(2.2)); }
vec3 toScreen(vec3 c) { return pow(max(c, 0.0), vec3(1.0 / 2.2)); }
float lum(vec3 c) { return dot(c, vec3(0.3, 0.59, 0.11)); }

// nearest point of a spherical Fibonacci lattice (Keinert et al.), used for dimples
vec3 dimple(vec3 p, float n) {
  float k = max(2.0, floor(log2(n * TAU * 0.5 * sqrt(5.0) * (1.0 - p.z * p.z)) / log2(PHI + 1.0)));
  float Fk = pow(PHI, k) / sqrt(5.0);
  vec2 F = vec2(round(Fk), round(Fk * PHI));
  vec2 ka = 2.0 * F / n;
  vec2 kb = TAU * (fract((F + 1.0) * PHI) - (PHI - 1.0));
  mat2 iB = mat2(ka.y, -ka.x, kb.y, -kb.x) / (ka.y * kb.x - ka.x * kb.y);
  vec2 c = floor(iB * vec2(atan(p.y, p.x), p.z - 1.0 + 1.0 / n));
  float best = 8.0;
  vec3 res = p;
  for (int s = 0; s < 4; s++) {
    vec2 uv = vec2(float(s & 1), float(s >> 1));
    float id = clamp(dot(F, uv + c), 0.0, n - 1.0);
    float phi = TAU * fract(id * PHI);
    float ct = 1.0 - (2.0 * id + 1.0) / n;
    float st = sqrt(max(0.0, 1.0 - ct * ct));
    vec3 q = vec3(cos(phi) * st, sin(phi) * st, ct);
    float d = dot(q - p, q - p);
    if (d < best) { best = d; res = q; }
  }
  return res;
}

void main() {
  vec3 ray = vec3((vUv.x * 2.0 - 1.0) * uTan.x, (1.0 - vUv.y * 2.0) * uTan.y, -1.0);
  vec4 geo = texture(uGeo, vUv);
  float Z = geo.r;
  float height = geo.g;
  vec3 photo = texture(uPhoto, vUv).rgb;

  if (uLens.x > 0.5 && vUv.x > uLens.z) {
    photo = mix(photo, texture(uMap, vUv).rgb, uLens.y);
  }
  vec3 col = toLinear(photo);

  // where this pixel sits in space; bare table snaps to the exact plane
  float planeZ = uPlane / min(dot(uUp, ray), -1e-4);
  float r = max(uBall.w, 1e-4);
  bool onTable = abs(height) < r * 0.45;
  vec3 P = ray * (onTable ? planeZ : Z);

  // ---- ball shadow and contact darkening, draped over real geometry
  if (uBall.w > 0.0 && uSunk < 0.5) {
    vec3 oc = uBall.xyz - P;
    float along = dot(oc, uLight);
    float dist2 = dot(oc, oc);
    if (along > -r && dist2 < 60.0 * r * r) {
      float off = sqrt(max(0.0, dist2 - along * along));
      float soft = r * 0.22 + max(along, 0.0) * 0.2;
      float sh = (1.0 - smoothstep(r - soft, r + soft, off)) * smoothstep(-r, r * 0.4, along);
      float fall = 1.0 / (1.0 + max(along, 0.0) / (r * 7.0));
      col *= 1.0 - 0.6 * sh * fall * uBallAlpha;
    }
    float h2 = dist2 / (r * r);
    float ao = clamp(dot(uUp, oc) / sqrt(dist2) / h2, 0.0, 1.0);
    col *= 1.0 - 0.7 * ao * uBallAlpha;
  }

  // ---- cup: a lined hole cut through the surface
  float sceneZ = Z;
  float inCup = 0.0;
  float rimT = 0.0;
  if (uCup.w > 0.0) {
    float R = uCup.w;
    rimT = dot(uUp, uCup.xyz) / min(dot(uUp, ray), -1e-4);
    vec3 q = ray * rimT - uCup.xyz;
    float d = length(q);
    float aa = max(uPixel * rimT * 0.75, 1e-5);
    // a foreground object nearer than the rim hides the cup
    float seen = smoothstep(-0.7 * R, -0.35 * R, Z - rimT);
    if (height < uCupHeight + R * 0.3) seen = 1.0;
    if (d < R * 2.4 && seen > 0.0) {
      vec3 qn = q / max(d, 1e-6);
      vec3 side = normalize(uLight - uUp * dot(uLight, uUp));
      // worn, slightly darkened collar and a lip that catches the light
      float collar = 1.0 - smoothstep(R, R * 1.5, d);
      col *= 1.0 - 0.28 * collar * seen;
      float lip = smoothstep(R * 1.13, R * 1.04, d) * smoothstep(R * 0.94, R * 1.0, d);
      col = mix(col, vec3(0.86, 0.85, 0.82) * (0.62 + 0.42 * max(0.0, -dot(qn, side))), lip * 0.85 * seen);
      col += vec3(1.0, 0.75, 0.4) * uCupGlow * smoothstep(R * 2.3, R, d) * 0.22 * seen;

      inCup = (1.0 - smoothstep(R - aa, R + aa, d)) * seen;
      if (inCup > 0.0) {
        vec3 dir = normalize(ray);
        float dn = min(dot(dir, uUp), -1e-3);
        vec3 flow = dir - uUp * dn;
        float A = max(dot(flow, flow), 1e-7);
        float B = dot(q, flow);
        float C = d * d - R * R;
        float s = (-B + sqrt(max(0.0, B * B - A * C))) / A;
        float sFloor = uCupDepth / -dn;
        vec3 inside;
        vec3 edgeCol = toLinear(textureLod(uPhoto, vUv, 3.0).rgb);
        if (s < sFloor) {
          vec3 w = q + flow * s;
          float below = -dn * s;
          vec3 wn = -normalize(w);
          float k = below / uCupDepth;
          vec3 liner = vec3(0.9, 0.89, 0.86);
          liner = mix(edgeCol * 0.5, liner, smoothstep(0.05, 0.09, k));
          float lz = max(dot(uLight, uUp), 0.15);
          vec3 up2 = w + (uLight - uUp * dot(uLight, uUp)) * (below / lz);
          float lit = smoothstep(R * 1.05, R * 0.8, length(up2)) * max(dot(wn, uLight), 0.0);
          inside = liner * (0.46 * pow(1.0 - k, 1.5) + 0.95 * lit + 0.035) * (0.35 + lum(edgeCol) * 1.6);
        } else {
          s = sFloor;
          inside = vec3(0.03, 0.029, 0.027) * (0.5 + lum(edgeCol)) * (0.55 + 0.45 * smoothstep(R, 0.0, length(q + flow * s)));
        }
        vec3 hitP = ray * rimT + dir * s;
        sceneZ = mix(sceneZ, -hitP.z, step(0.5, inCup));
        col = mix(col, inside, inCup);
      }
    }
  }

  // ---- the ball
  if (uBall.w > 0.0) {
    vec3 dir = normalize(ray);
    float b = dot(dir, uBall.xyz);
    float bb = dot(uBall.xyz, uBall.xyz);
    float miss = sqrt(max(0.0, bb - b * b));
    float aa = uPixel * -uBall.z * 0.75;
    float cover = 1.0 - smoothstep(r - aa, r + aa * 0.5, miss);
    if (cover > 0.0) {
      float t = b - sqrt(max(0.0, r * r - miss * miss));
      vec3 H = dir * t;
      vec3 n = normalize(H - uBall.xyz);
      float hitZ = -H.z;
      // hidden by anything that stands clearly in front of it
      float front = hitZ - sceneZ;
      float hide = smoothstep(r * 0.45, r * 0.9, front);
      float ballLift = dot(uUp, uBall.xyz) - uPlane - r;
      hide *= smoothstep(ballLift + r * 0.12, ballLift + r * 0.4, height);
      if (inCup > 0.5) hide = smoothstep(0.0, r * 0.1, front);
      if (uCup.w > 0.0 && uSunk > 0.5 && inCup < 0.5) {
        // below the rim, the surface itself hides it
        float over = dot(H - uCup.xyz, uUp);
        hide = max(hide, 1.0 - smoothstep(-r * 0.05, r * 0.05, over));
      }
      float a = cover * (1.0 - hide) * uBallAlpha;
      if (a > 0.0) {
        float pxRadius = r / (uPixel * -uBall.z);
        vec3 local = transpose(uSpin) * n;
        vec3 bn = n;
        float detail = smoothstep(5.0, 14.0, pxRadius);
        if (detail > 0.0) {
          vec3 c = dimple(local, 190.0);
          vec3 to = c - local;
          float dd = length(to);
          float bowl = smoothstep(0.125, 0.09, dd) * smoothstep(0.0, 0.07, dd);
          bn = normalize(n + (uSpin * to) / max(dd, 1e-4) * bowl * 0.3 * detail);
        }
        vec3 floorCol = toLinear(textureLod(uPhoto, uBallUv, 5.0).rgb);
        vec3 roomCol = toLinear(textureLod(uPhoto, vec2(0.5), 9.0).rgb);
        // a ball sitting in a photographed shadow should be in shadow too
        float local01 = clamp(lum(toLinear(textureLod(uPhoto, uBallUv, 4.0).rgb)) / max(lum(roomCol), 0.02), 0.35, 1.35);
        float key = mix(0.75, 1.1, smoothstep(0.35, 1.3, local01));
        float up = dot(bn, uUp);
        float diff = max(dot(bn, uLight), 0.0);
        vec3 amb = mix(floorCol * 0.95, vec3(0.3) + roomCol * 0.42, 0.5 + 0.5 * up);
        vec3 alb = vec3(0.93, 0.925, 0.9);
        vec3 c = alb * (amb + vec3(1.0, 0.96, 0.89) * diff * key * 0.85);
        c *= mix(0.5, 1.0, smoothstep(-1.0, 0.15, dot(n, uUp)));
        vec3 refl = reflect(dir, bn);
        c += vec3(1.0, 0.97, 0.92) * pow(max(dot(refl, uLight), 0.0), 46.0) * 0.55 * key;
        float fres = pow(1.0 - max(-dot(dir, n), 0.0), 4.0);
        c += (roomCol * 0.5 + 0.06) * fres * 0.4;
        c = c / (1.0 + c * 0.12);
        col = mix(col, c, a);
      }
    }
  }

  outColor = vec4(toScreen(col), 1.0);
}`;
