import { FRAG, VERT } from './shaders.ts';
import type { Frame, Vec3 } from '../perception/geometry.ts';
import type { Raster } from '../perception/types.ts';

export interface GeoField {
  width: number;
  height: number;
  /** rgba: depth, height, 0, 0 (course units) */
  data: Float32Array;
}

export interface StageScene {
  photo: TexImageSource;
  geo: GeoField;
  frame: Frame;
  light: Vec3;
}

export interface BallView {
  x: number;
  y: number;
  /** underside height */
  z: number;
  radius: number;
  /** row-major orientation in the course frame */
  spin: number[];
  alpha: number;
  sunk: boolean;
}

export interface CupView {
  x: number;
  y: number;
  z: number;
  radius: number;
  depth: number;
  glow: number;
}

export interface LensView {
  on: boolean;
  opacity: number;
  split: number;
}

const UNIFORMS = [
  'uPhoto', 'uGeo', 'uMap', 'uTan', 'uPixel', 'uUp', 'uPlane', 'uLight', 'uBall', 'uSpin', 'uBallUv', 'uCup',
  'uCupDepth', 'uCupHeight', 'uSunk', 'uBallAlpha', 'uLens', 'uCupGlow',
] as const;

/** WebGL2 compositor for the photo, ball and cup. */
export class Stage {
  private gl: WebGL2RenderingContext;
  private canvas: HTMLCanvasElement;
  private loc = {} as Record<(typeof UNIFORMS)[number], WebGLUniformLocation | null>;
  private tex: { photo: WebGLTexture; geo: WebGLTexture; map: WebGLTexture };
  private scene: StageScene | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    if (!gl) throw new Error('This browser does not support WebGL 2, which PhotoPutt needs to draw the course.');
    this.gl = gl;
    const program = gl.createProgram();
    for (const [type, code] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, code);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'Shader failed to compile');
      gl.attachShader(program, s);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? 'Shader failed to link');
    gl.useProgram(program);
    for (const u of UNIFORMS) this.loc[u] = gl.getUniformLocation(program, u);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const a = gl.getAttribLocation(program, 'aPos');
    gl.enableVertexAttribArray(a);
    gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
    this.tex = { photo: gl.createTexture(), geo: gl.createTexture(), map: gl.createTexture() };
    gl.uniform1i(this.loc.uPhoto, 0);
    gl.uniform1i(this.loc.uGeo, 1);
    gl.uniform1i(this.loc.uMap, 2);
    this.bind(2, this.tex.map);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
  }

  private bind(unit: number, t: WebGLTexture) {
    this.gl.activeTexture(this.gl.TEXTURE0 + unit);
    this.gl.bindTexture(this.gl.TEXTURE_2D, t);
  }

  private wrap(min: number) {
    const gl = this.gl;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, min);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  }

  setScene(scene: StageScene) {
    const gl = this.gl;
    this.scene = scene;
    this.bind(0, this.tex.photo);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, scene.photo);
    this.wrap(gl.LINEAR_MIPMAP_LINEAR);
    gl.generateMipmap(gl.TEXTURE_2D);
    this.bind(1, this.tex.geo);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, scene.geo.width, scene.geo.height, 0, gl.RGBA, gl.FLOAT, scene.geo.data);
    this.wrap(gl.LINEAR);
  }

  setLensMap(map: Raster | null) {
    if (!map) return;
    const gl = this.gl;
    this.bind(2, this.tex.map);
    const bytes = map.data instanceof Uint8Array ? map.data : new Uint8Array(map.data.buffer, map.data.byteOffset, map.data.byteLength);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, map.width, map.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
    this.wrap(gl.LINEAR);
  }

  resize(width: number, height: number, dpr: number) {
    const w = Math.max(1, Math.round(width * dpr));
    const h = Math.max(1, Math.round(height * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  draw(ball: BallView | null, cup: CupView | null, lens: LensView) {
    const { gl, loc, scene } = this;
    if (!scene) return;
    const { frame } = scene;
    const { cam } = frame;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    const tx = cam.width / 2 / cam.f;
    gl.uniform2f(loc.uTan, tx, cam.height / 2 / cam.f);
    gl.uniform1f(loc.uPixel, (2 * tx) / this.canvas.width);
    gl.uniform3f(loc.uUp, ...frame.n);
    gl.uniform1f(loc.uPlane, frame.d);
    gl.uniform3f(loc.uLight, ...scene.light);
    if (ball) {
      const c = frame.toCamera(ball.x, ball.y, ball.z + ball.radius);
      gl.uniform4f(loc.uBall, c[0], c[1], c[2], ball.radius);
      const foot = frame.project(ball.x, ball.y, ball.z);
      gl.uniform2f(loc.uBallUv, foot.u / cam.width, foot.v / cam.height);
      gl.uniform1f(loc.uSunk, ball.sunk ? 1 : 0);
      gl.uniform1f(loc.uBallAlpha, ball.alpha);
      gl.uniformMatrix3fv(loc.uSpin, false, this.spinToCamera(ball.spin, frame));
    } else gl.uniform4f(loc.uBall, 0, 0, -1, 0);
    if (cup) {
      const c = frame.toCamera(cup.x, cup.y, cup.z);
      gl.uniform4f(loc.uCup, c[0], c[1], c[2], cup.radius);
      gl.uniform1f(loc.uCupDepth, cup.depth);
      gl.uniform1f(loc.uCupHeight, cup.z);
      gl.uniform1f(loc.uCupGlow, cup.glow);
    } else gl.uniform4f(loc.uCup, 0, 0, -1, 0);
    gl.uniform3f(loc.uLens, lens.on ? 1 : 0, lens.opacity, lens.split);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** Column-major (basis * spin) for WebGL. */
  private spinToCamera(s: number[], f: Frame): Float32Array {
    const B = [f.ex[0], f.ey[0], f.n[0], f.ex[1], f.ey[1], f.n[1], f.ex[2], f.ey[2], f.n[2]];
    const out = new Float32Array(9);
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        out[c * 3 + r] = B[r * 3] * s[c] + B[r * 3 + 1] * s[3 + c] + B[r * 3 + 2] * s[6 + c];
      }
    }
    return out;
  }

  dispose() {
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
