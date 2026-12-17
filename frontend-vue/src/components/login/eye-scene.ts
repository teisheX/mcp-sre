import { createPrivacyTransition, PRIVACY_DURATION_MS, EYE_OPEN, EYE_CLOSED } from './privacy-transition';
/** A procedural 3D optical assembly, ray-marched in WebGL2. No external assets or telemetry. */
const vertex = `#version 300 es
in vec2 position;
void main(){gl_Position=vec4(position,0.,1.);}`;
const fragment = `#version 300 es
precision highp float;
out vec4 color;
uniform vec2 resolution;
uniform vec2 gaze;
uniform float time;
uniform float closure;

float sq(float x){return x*x;}
mat2 rotate(float a){float c=cos(a),s=sin(a);return mat2(c,-s,s,c);}
float torus(vec3 p,float r,float w){return length(vec2(length(p.xy)-r,p.z))-w;}
vec3 local(vec3 p){p.xz=rotate(gaze.x)*p.xz;p.yz=rotate(gaze.y)*p.yz;p.y/=closure;return p;}
vec2 model(vec3 world){
 vec3 p=local(world);
 // Recessed metallic lens with a genuinely convex surface.
 vec3 q=p-vec3(0.,0.,-.12);
 float bowl=(length(q/vec3(1.07,1.07,.36))-1.)*.36;
 vec2 hit=vec2(bowl,1.);
 // Tubular eyelids follow an almond curve in three dimensions.
 float x=clamp(p.x,-2.55,2.55);
 float arch=1.12*(1.-sq(x/2.55));
 float lid=length(vec3(p.x-x,abs(p.y)-arch,p.z-(-.2+.21*(1.-abs(x)/2.55))))-.049;
 if(lid<hit.x)hit=vec2(lid,2.);
 vec3 back=p;back.y*=1.62;back.z+=.52;back.xz=rotate(.17)*back.xz;
 float orbit=torus(back,1.89,.013)*.65;
 if(orbit<hit.x)hit=vec2(orbit,3.);
 back=p;back.yz=rotate(.72)*back.yz;back.z+=.7;
 float orbit2=torus(back,1.62,.009)*.7;
 if(orbit2<hit.x)hit=vec2(orbit2,3.);
 return vec2(hit.x*min(closure,.7),hit.y);
}
vec3 normalAt(vec3 p){vec2 e=vec2(.0015,0.);return normalize(vec3(model(p+e.xyy).x-model(p-e.xyy).x,model(p+e.yxy).x-model(p-e.yxy).x,model(p+e.yyx).x-model(p-e.yyx).x));}
void main(){
 vec2 uv=(gl_FragCoord.xy-.5*resolution)/resolution.y;
 vec3 origin=vec3(0.,.05,9.2);
 vec3 ray=normalize(vec3(uv*5.7,-9.2));
 // Intersect a conservative local bounding box before evaluating any SDF.
 vec3 ro=local(origin),rd=local(ray);
 vec3 nearPlane=(-vec3(2.66,1.75,1.9)-ro)/rd;
 vec3 farPlane=(vec3(2.66,1.75,1.9)-ro)/rd;
 vec3 lo=min(nearPlane,farPlane),hi=max(nearPlane,farPlane);
 float entry=max(max(lo.x,lo.y),lo.z),exit=min(min(hi.x,hi.y),hi.z);
 float travel=max(entry,0.);vec2 surface=vec2(1.);vec3 p=origin;
 for(int i=0;i<100;i++){
  if(entry>exit || travel>exit)break;
  p=origin+ray*travel;surface=model(p);
  if(surface.x<.002 || travel>16.)break;
  travel+=max(surface.x,.002);
 }
 vec3 rgb=vec3(0.);float alpha=0.;
 if(surface.x<.006&&travel<16.&&entry<=exit&&travel<=exit){
  vec3 n=normalAt(p);vec3 lp=local(p);
  vec3 light=normalize(vec3(-3.,4.,6.)-p);vec3 view=normalize(origin-p);
  float diffuse=max(dot(n,light),0.);float spec=pow(max(dot(reflect(-light,n),view),0.),40.);
  float fresnel=pow(1.-max(dot(n,view),0.),3.);
  rgb=vec3(.028,.075,.12)*(.3+diffuse*.9)+vec3(.38,.65,.79)*spec*.65+vec3(.06,.17,.22)*fresnel;
  if(surface.y<1.5){
   float r=length(lp.xy);float angle=atan(lp.y,lp.x);
   float rings=pow(.5+.5*cos(r*99.),22.);
   float fine=pow(.5+.5*cos(angle*144.+sin(r*40.)*.35),20.);
   float zone=smoothstep(.34,.4,r)*(1.-smoothstep(.96,1.04,r));
   float pulse=.86+.12*sin(time*.75+r*3.);
   rgb+=zone*(vec3(.08,.4,.53)*rings*.65+vec3(.025,.17,.24)*fine)*pulse;
   // Dark pupil is the lens's central aperture, with a lit recessed rim.
   float rim=exp(-sq((r-.35)*100.));
   rgb+=rim*vec3(.3,.8,.9);
   if(r<.33)rgb=vec3(.003,.011,.023)+vec3(.11,.19,.24)*spec*.24;
   float scanAngle=angle-time*.22;
   float scan=pow(max(cos(scanAngle),0.),90.)*exp(-sq((r-.99)*65.));
   rgb+=vec3(.3,.7,.8)*scan*.75;
   float glint=exp(-length((lp.xy-vec2(-.13,.16))*vec2(32.,65.)));
   rgb+=glint*vec3(.5,.8,.9);
  }else if(surface.y<2.5){
   rgb+=vec3(.1,.33,.43)*(.2+fresnel*.65+diffuse*.6);
  }else{rgb=vec3(.1,.26,.35)*(.5+diffuse*.3);}
  alpha=1.;
 }
 color=vec4(rgb,alpha);
}`;

const particleVertex = `#version 300 es
in vec4 position;
uniform vec2 resolution;
uniform float time;
void main(){
 vec3 p=position.xyz;
 p.x+=sin(time*.1+position.w)*.04;p.y+=cos(time*.12+position.w)*.025;
 vec2 uv=(p.xy-vec2(0.,.05))*9.2/(9.2-p.z)/5.7;
 gl_Position=vec4(uv*2./vec2(resolution.x/resolution.y,1.),0.,1.);
 gl_PointSize=3.;
}`;
const particleFragment = `#version 300 es
precision mediump float;
out vec4 color;
uniform float points;
void main(){
 float a=points>.5 ? (1.-smoothstep(.05,.5,length(gl_PointCoord-.5)))*.55 : .12;
 color=vec4(.25,.6,.77,a);
}`;

type CaptureCommand = { action: 'freeze' | 'resume'; time?: number; id?: number };

export function createEye(host: HTMLElement, privacy: () => boolean) {
  const compact = window.matchMedia('(max-width: 760px)').matches;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  // Explicit opt-in from the isolated browser harness. No capture listener in normal use.
  const captureEnabled = (window as Window & { __MCP_EYE_CAPTURE__?: boolean }).__MCP_EYE_CAPTURE__ === true;
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  canvas.tabIndex = -1;
  const gl = canvas.getContext('webgl2', {
    alpha: true,
    antialias: false,
    powerPreference: 'low-power',
    premultipliedAlpha: false,
  });
  if (!gl) throw new Error('WebGL unavailable');
  const shaders: WebGLShader[] = [],
    programs: WebGLProgram[] = [],
    buffers: WebGLBuffer[] = [];
  const release = () => {
    buffers.forEach((buffer) => gl.deleteBuffer(buffer));
    programs.forEach((program) => gl.deleteProgram(program));
    shaders.forEach((shader) => gl.deleteShader(shader));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    canvas.remove();
  };
  function compile(type: number, source: string) {
    const shader = gl!.createShader(type);
    if (!shader) throw new Error('Shader unavailable');
    shaders.push(shader);
    gl!.shaderSource(shader, source);
    gl!.compileShader(shader);
    if (!gl!.getShaderParameter(shader, gl!.COMPILE_STATUS)) throw new Error('Shader compilation failed');
    return shader;
  }
  function program(vs: string, fs: string) {
    const p = gl!.createProgram();
    if (!p) throw new Error('Program unavailable');
    programs.push(p);
    gl!.attachShader(p, compile(gl!.VERTEX_SHADER, vs));
    gl!.attachShader(p, compile(gl!.FRAGMENT_SHADER, fs));
    gl!.bindAttribLocation(p, 0, 'position');
    gl!.linkProgram(p);
    if (!gl!.getProgramParameter(p, gl!.LINK_STATUS)) throw new Error('Program linking failed');
    return p;
  }
  function buffer(values: number[]) {
    const b = gl!.createBuffer();
    if (!b) throw new Error('Buffer unavailable');
    buffers.push(b);
    gl!.bindBuffer(gl!.ARRAY_BUFFER, b);
    gl!.bufferData(gl!.ARRAY_BUFFER, new Float32Array(values), gl!.STATIC_DRAW);
    return b;
  }
  let eyeProgram: WebGLProgram,
    particleProgram: WebGLProgram,
    triangle: WebGLBuffer,
    particles: WebGLBuffer,
    connections: WebGLBuffer;
  const count = compact ? 24 : 60;
  const positions: number[] = [],
    lines: number[] = [];
  for (let i = 0; i < count; i++)
    positions.push(Math.sin(i * 127.1) * 3.9, Math.cos(i * 43.7) * 2, -1.2 + Math.sin(i * 9.2), i);
  for (let i = 1; i < 16; i++) {
    const a = positions.slice((i - 1) * 4, i * 4),
      b = positions.slice(i * 4, (i + 1) * 4);
    if (Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 1.6) lines.push(...a, ...b);
  }
  try {
    eyeProgram = program(vertex, fragment);
    particleProgram = program(particleVertex, particleFragment);
    triangle = buffer([-1, -1, 3, -1, -1, 3]);
    particles = buffer(positions);
    connections = buffer(lines);
    gl.enableVertexAttribArray(0);
  } catch (error) {
    release();
    throw error;
  }
  const uniforms = (p: WebGLProgram, names: string[]) =>
    Object.fromEntries(names.map((name) => [name, gl.getUniformLocation(p, name)]));
  const eyeUniforms = uniforms(eyeProgram, ['resolution', 'gaze', 'time', 'closure']);
  const particleUniforms = uniforms(particleProgram, ['resolution', 'time', 'points']);
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  const renderer = debug?.UNMASKED_RENDERER_WEBGL
    ? String(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL))
    : 'unknown';
  const software = /swiftshader|llvmpipe|lavapipe|software/i.test(renderer);
  const fps = software ? 15 : 30;
  // Nonblocking timer queries are diagnostic-only; unsupported/disjoint samples are omitted.
  const timer = captureEnabled ? gl.getExtension('EXT_disjoint_timer_query_webgl2') : null;
  const query = timer?.TIME_ELAPSED_EXT ? gl.createQuery() : null;
  let queryPending = false;
  const gpuMs: number[] = [];
  host.appendChild(canvas);
  const privacyTransition = createPrivacyTransition(privacy() ? EYE_CLOSED : EYE_OPEN);
  let privacyState = privacyTransition.sample(window.performance.now());
  let disposed = false,
    lost = false,
    frame = 0,
    targetX = 0,
    targetY = 0,
    x = 0,
    y = 0,
    closed = privacyState.value,
    time = 0,
    previous = 0;
  let width = 0,
    height = 0,
    frozen = false,
    frames = 0,
    drawSubmitMs = 0,
    generation = 0,
    captureAck = 0,
    resizeEvents = 0,
    deferredResize = false,
    deferredRefresh = false;
  function metrics() {
    if (captureEnabled)
      host.dataset.eyeMetrics = JSON.stringify({
        frames,
        time,
        closure: closed,
        privacyDurationMs: PRIVACY_DURATION_MS,
        privacyProgress: privacyState.progress,
        privacyComplete: privacyState.complete,
        privacyElapsedMs: privacyState.elapsedMs,
        privacyTarget: privacyState.target,
        frozen,
        reduced: reduced.matches,
        scheduled: frame ? 1 : 0,
        width,
        height,
        particles: count,
        software,
        renderer,
        fps,
        drawSubmitMs,
        gpuMs: gpuMs.slice(-60),
        captureAck,
        resizeEvents,
        deferredResize,
        deferredRefresh,
        gazeX: x,
        gazeY: y,
      });
  }
  function bind(p: WebGLProgram, b: WebGLBuffer, size: number) {
    gl!.useProgram(p);
    gl!.bindBuffer(gl!.ARRAY_BUFFER, b);
    gl!.vertexAttribPointer(0, size, gl!.FLOAT, false, 0, 0);
  }
  function draw() {
    if (queryPending && query && gl!.getQueryParameter(query, gl!.QUERY_RESULT_AVAILABLE)) {
      if (!gl!.getParameter(timer.GPU_DISJOINT_EXT))
        gpuMs.push(Number(gl!.getQueryParameter(query, gl!.QUERY_RESULT)) / 1e6);
      if (gpuMs.length > 120) gpuMs.shift();
      queryPending = false;
    }
    const timing = !!query && !queryPending;
    if (timing) gl!.beginQuery(timer.TIME_ELAPSED_EXT, query);
    const start = window.performance.now();
    gl!.disable(gl!.BLEND);
    bind(eyeProgram, triangle, 2);
    gl!.uniform2f(eyeUniforms.resolution, width, height);
    gl!.uniform2f(eyeUniforms.gaze, privacy() ? -0.16 : x, y);
    gl!.uniform1f(eyeUniforms.time, time);
    gl!.uniform1f(eyeUniforms.closure, closed);
    gl!.drawArrays(gl!.TRIANGLES, 0, 3);
    gl!.enable(gl!.BLEND);
    gl!.blendFunc(gl!.SRC_ALPHA, gl!.ONE_MINUS_SRC_ALPHA);
    bind(particleProgram, connections, 4);
    gl!.uniform2f(particleUniforms.resolution, width, height);
    gl!.uniform1f(particleUniforms.time, time);
    gl!.uniform1f(particleUniforms.points, 0);
    if (lines.length) gl!.drawArrays(gl!.LINES, 0, lines.length / 4);
    bind(particleProgram, particles, 4);
    gl!.uniform1f(particleUniforms.points, 1);
    gl!.drawArrays(gl!.POINTS, 0, count);
    if (timing) {
      gl!.endQuery(timer.TIME_ELAPSED_EXT);
      queryPending = true;
    }
    drawSubmitMs = window.performance.now() - start;
    frames++;
  }
  function stopLoop() {
    generation++;
    window.cancelAnimationFrame(frame);
    frame = 0;
  }
  function schedule() {
    const expected = generation;
    frame = window.requestAnimationFrame((now) => {
      // A cancelled callback can already be queued. It cannot draw or clear a newer RAF.
      if (expected !== generation || disposed || lost || frozen) return;
      frame = 0;
      render(now);
    });
  }
  function render(now = 0, force = false, captureFrame = false) {
    if (disposed || lost || document.hidden || (frozen && !captureFrame)) return;
    if (!force && previous && now - previous < 1000 / fps) {
      schedule();
      return;
    }
    const delta = previous ? Math.min((now - previous) / 1000, 0.15) : 1 / fps;
    previous = now;
    const still = reduced.matches || frozen;
    if (!still) time += delta;
    const blend = still ? 1 : 1 - Math.exp(-delta * 4);
    x += ((still ? 0 : targetX * 0.13 + Math.sin(time * 0.23) * 0.045) - x) * blend;
    y += ((still ? 0 : targetY * 0.07 + Math.cos(time * 0.17) * 0.02) - y) * blend;
    const privacyNow = window.performance.now();
    privacyTransition.setTarget(privacy() ? EYE_CLOSED : EYE_OPEN, privacyNow);
    if (reduced.matches) privacyTransition.finish(privacyNow);
    privacyState = privacyTransition.sample(privacyNow);
    closed = privacyState.value;
    draw();
    if (!still) schedule();
    metrics();
  }
  function sync() {
    if (frozen) {
      deferredRefresh = true;
      metrics();
      return;
    }
    const now = window.performance.now();
    if (document.hidden) privacyTransition.pause(now);
    else privacyTransition.resume(now);
    stopLoop();
    previous = 0;
    if (!disposed && !lost && !document.hidden) render(0, true);
    metrics();
  }
  function pointer(event: PointerEvent) {
    if (reduced.matches || frozen || compact || event.pointerType === 'touch') return;
    targetX = Math.max(-1, Math.min(1, (event.clientX / window.innerWidth) * 2 - 1));
    targetY = Math.max(-1, Math.min(1, (event.clientY / window.innerHeight) * 2 - 1));
  }
  const reset = () => {
    targetX = 0;
    targetY = 0;
  };
  function applySize() {
    const rect = host.getBoundingClientRect();
    if (!rect.width || !rect.height || disposed) return false;
    const maxPixels = software ? (compact ? 100000 : 220000) : 700000;
    const ratio = Math.min(
      window.devicePixelRatio || 1,
      compact ? 1 : 1.25,
      1000 / rect.width,
      Math.sqrt(maxPixels / (rect.width * rect.height)),
    );
    const w = Math.round(rect.width * ratio),
      h = Math.round(rect.height * ratio);
    deferredResize = false;
    if (width === w && height === h) return false;
    width = w;
    height = h;
    canvas.width = w;
    canvas.height = h;
    gl!.viewport(0, 0, w, h);
    return true;
  }
  const resize = new ResizeObserver(() => {
    resizeEvents++;
    if (frozen) {
      deferredResize = true;
      metrics();
      return;
    }
    if (applySize()) sync();
    else metrics();
  });
  const contextLost = (event: Event) => {
    event.preventDefault();
    lost = true;
    privacyTransition.pause(window.performance.now());
    stopLoop();
    host.dataset.scene = 'fallback';
    metrics();
  };
  const capture = (event: Event) => {
    const command = (event as CustomEvent<CaptureCommand>).detail;
    if (!command || !['freeze', 'resume'].includes(command.action)) return;
    if (
      command.time !== undefined &&
      (!Number.isFinite(command.time) || command.time < 0 || command.time > 3600)
    )
      return;
    if (command.id !== undefined && (!Number.isSafeInteger(command.id) || command.id < 1)) return;
    if (command.action === 'resume') {
      frozen = false;
      privacyTransition.resume(window.performance.now());
      captureAck = 0;
      deferredRefresh = false;
      applySize();
      sync();
      return;
    }
    if (frozen || disposed || lost || document.hidden) return;
    stopLoop();
    applySize();
    frozen = true;
    deferredRefresh = false;
    const now = window.performance.now();
    privacyTransition.setTarget(privacy() ? EYE_CLOSED : EYE_OPEN, now);
    if (command.time !== undefined) privacyTransition.finish(now);
    privacyTransition.pause(now);
    if (command.time !== undefined) time = command.time;
    render(0, true, true);
    // Test harness only. Acknowledge after the GPU has completed the single final draw.
    gl!.finish();
    captureAck = command.id ?? 1;
    metrics();
    host.dispatchEvent(
      new CustomEvent('mcp-eye-captured', { detail: { id: captureAck, frames, width, height } }),
    );
  };
  canvas.addEventListener('webglcontextlost', contextLost);
  window.addEventListener('pointermove', pointer, { passive: true });
  window.addEventListener('blur', reset);
  document.addEventListener('visibilitychange', sync);
  reduced.addEventListener('change', sync);
  if (captureEnabled) host.addEventListener('mcp-eye-capture', capture);
  resize.observe(host);
  host.dataset.scene = 'webgl';
  return {
    refresh: () => {
      if (frozen) {
        sync();
        return;
      }
      const now = window.performance.now();
      privacyTransition.setTarget(privacy() ? EYE_CLOSED : EYE_OPEN, now);
      if (reduced.matches) sync();
    },
    dispose: () => {
      disposed = true;
      stopLoop();
      resize.disconnect();
      window.removeEventListener('pointermove', pointer);
      window.removeEventListener('blur', reset);
      document.removeEventListener('visibilitychange', sync);
      reduced.removeEventListener('change', sync);
      canvas.removeEventListener('webglcontextlost', contextLost);
      host.removeEventListener('mcp-eye-capture', capture);
      if (query) gl!.deleteQuery(query);
      release();
      delete host.dataset.eyeMetrics;
    },
  };
}
