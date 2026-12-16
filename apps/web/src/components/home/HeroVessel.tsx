'use client';

import { type RefObject, useEffect, useRef, useState } from 'react';

const CAT_BODY_PATH =
  'M50 90 C29 90 14 78 14 59 C14 51 16 45 19 40 L22 9 L45 27 C47 26.6 48.5 26.5 50 26.5 C51.5 26.5 53 26.6 55 27 L78 9 L81 40 C84 45 86 51 86 59 C86 78 71 90 50 90 Z';

export const HERO_VESSEL_VS = 'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}';

export const HERO_VESSEL_FS = `precision highp float;uniform vec2 uR;uniform float uT,uL,uP;
float smin(float a,float b,float k){float h=clamp(.5+.5*(b-a)/k,0.,1.);return mix(b,a,h)-k*h*(1.-h);}
float A;
float sdf(vec2 p){
 float cx=.5*A+.004*sin(p.y*30.+uT*4.);
 float s=uL+.006*sin(p.x*40.+uT*3.)+.004*sin(p.x*71.-uT*5.)+.014*uP*exp(-abs(p.x-cx)*45.)*sin(uT*9.)*step(p.y,.46);
 float d=p.y-s;
 /* keep the pool out of the gap between the ears: only the stream may live there */
 float dR=max(abs(p.x-.5*A)-.031,.456-p.y);
 d=max(d,-dR);
 float si=min(s,.452);
 if(uP>.02){
  float w=.011*uP*(.82+.18*sin(p.y*55.-uT*22.));
  d=smin(d,max(abs(p.x-cx)-w,si-p.y),.03);
  for(int i=0;i<7;i++){float f=float(i);float ph=fract(uT*.85+f/7.);vec2 c=vec2(cx+.008*sin(f*7.3+uT*2.),mix(1.02,si,ph*ph));float r=.011*uP*(.7+.3*sin(f*3.1));d=smin(d,length(p-c)-r,.022);}
  if(s<.45){for(int i=0;i<4;i++){float f=float(i);float ph=fract(uT*1.3+f/4.);float dir=mod(f,2.)*2.-1.;vec2 c=vec2(cx+dir*(.02+.07*ph),s+.05*sin(ph*3.1416));d=smin(d,length(p-c)-.008*uP*(1.-ph),.015);}}
 }
 return d;}
void main(){vec2 uv=gl_FragCoord.xy/uR;A=uR.x/uR.y;vec2 p=vec2(uv.x*A,uv.y);
 float d=sdf(p);float e=.0025;
 vec2 g=vec2(sdf(p+vec2(e,0.))-sdf(p-vec2(e,0.)),sdf(p+vec2(0.,e))-sdf(p-vec2(0.,e)))/(2.*e);
 float depth=smoothstep(0.,.05,-d);
 vec3 n=normalize(vec3(-g*(1.-depth)*1.4,1.));
 vec3 l=normalize(vec3(-.45,.6,.75));
 float df=clamp(dot(n,l),0.,1.);
 float sp=pow(clamp(dot(reflect(-l,n),vec3(0,0,1)),0.,1.),28.);
 float k=clamp((p.y)/(uL+.001),0.,1.);
 vec3 deep=vec3(.70,.33,.03),mid=vec3(.85,.57,.09),top=vec3(.92,.70,.03);
 vec3 c=mix(deep,mid,smoothstep(0.,.6,k));c=mix(c,top,smoothstep(.6,1.,k));
 float band=sin(p.x*22.+p.y*16.+uT*1.4+sin(p.y*31.-uT*1.1)*1.6);
 c*=.9+.12*band*depth;
 c=c*(.72+.42*df)+sp*vec3(1.,.93,.75)*.85;
 float rim=smoothstep(.006,0.,abs(d))*(1.-depth);c+=rim*vec3(.35,.25,.08);
 float a=smoothstep(.0018,-.0018,d);
 gl_FragColor=vec4(c*a,a);}`;

export const HERO_CAPTIONS = [
  'Empty: just a meme.',
  'Pouring: fees, swapped into real assets.',
  'Full: holders get paid. Purr.',
] as const;

export interface HeroVesselState {
  readonly progress: number;
  readonly fill: number;
  readonly uL: number;
  readonly pour: number;
  readonly captionIndex: 0 | 1 | 2;
  readonly showSleepFace: boolean;
  readonly showZ: boolean;
  readonly cssLevelPercent: number;
  readonly headingWidth: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = clamp((value - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Pure scroll-to-shader state curve matching the reference vessel specification. */
export function computeHeroVesselState(rawProgress: number, reducedMotion = false): HeroVesselState {
  const progress = reducedMotion ? 1 : clamp(rawProgress, 0, 1);
  const fill = smoothstep(0.06, 0.82, progress);
  const uL = 0.055 + fill * 0.53;
  const pour =
    !reducedMotion && progress > 0.03 && progress < 0.86
      ? smoothstep(0.03, 0.1, progress) * (1 - smoothstep(0.78, 0.86, progress))
      : 0;
  const captionIndex: 0 | 1 | 2 = progress < 0.08 ? 0 : progress < 0.84 ? 1 : 2;

  return {
    progress,
    fill,
    uL,
    pour,
    captionIndex,
    showSleepFace: fill < 0.55,
    showZ: fill < 0.1,
    cssLevelPercent: fill * 62 + 4,
    headingWidth: 100 + progress * 14,
  };
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

const DEFAULT_TOASTS = [
  '+0.0004 UBTC to holders',
  'Buy 12.0 HYPE',
  '+1 holder',
  'Bitcoin landed',
  'Buy 3.2 HYPE',
  '+0.0011 UBTC to holders',
] as const;

export interface HeroVesselProps {
  readonly heroRef: RefObject<HTMLElement | null>;
  readonly h1Ref: RefObject<HTMLHeadingElement | null>;
  readonly toastItems?: readonly string[];
}

/** Scroll-driven cat vessel with verbatim WebGL molten-gold shader, CSS fallback, and offscreen/hidden rAF pause. */
export function HeroVessel({ heroRef, h1Ref, toastItems }: HeroVesselProps) {
  const vesselRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const faceSleepRef = useRef<SVGGElement | null>(null);
  const faceContentRef = useRef<SVGGElement | null>(null);
  const zzRef = useRef<SVGGElement | null>(null);
  const capRefs = useRef<Array<HTMLSpanElement | null>>([null, null, null]);
  const toastsRef = useRef<HTMLDivElement | null>(null);
  const toastPoolRef = useRef<readonly string[]>(DEFAULT_TOASTS);

  const [webglUnavailable, setWebglUnavailable] = useState(false);

  useEffect(() => {
    toastPoolRef.current = toastItems && toastItems.length > 0 ? toastItems : DEFAULT_TOASTS;
  }, [toastItems]);

  useEffect(() => {
    const vesselEl = vesselRef.current;
    const canvasEl = canvasRef.current;
    const heroEl = heroRef.current;
    if (!vesselEl || !canvasEl || !heroEl || typeof window === 'undefined') return;

    const media =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;

    let reduced = prefersReducedMotion();
    let state = computeHeroVesselState(0, reduced);
    let inViewport = true;
    let tabVisible = document.visibilityState !== 'hidden';
    let rafId = 0;

    let gl: WebGLRenderingContext | null = null;
    let uniforms: {
      uR: WebGLUniformLocation | null;
      uT: WebGLUniformLocation | null;
      uL: WebGLUniformLocation | null;
      uP: WebGLUniformLocation | null;
    } | null = null;
    let glProgram: WebGLProgram | null = null;
    let glBuffer: WebGLBuffer | null = null;

    try {
      gl = canvasEl.getContext('webgl', {
        premultipliedAlpha: true,
        alpha: true,
        antialias: true,
      });
    } catch {
      gl = null;
    }

    if (gl) {
      try {
        const compile = (type: number, source: string): WebGLShader => {
          const shader = gl!.createShader(type);
          if (!shader) throw new Error('Unable to allocate WebGL shader');
          gl!.shaderSource(shader, source);
          gl!.compileShader(shader);
          if (!gl!.getShaderParameter(shader, gl!.COMPILE_STATUS)) {
            throw new Error(gl!.getShaderInfoLog(shader) ?? 'Shader compile failed');
          }
          return shader;
        };

        glProgram = gl.createProgram();
        if (!glProgram) throw new Error('Unable to allocate WebGL program');
        const vs = compile(gl.VERTEX_SHADER, HERO_VESSEL_VS);
        const fs = compile(gl.FRAGMENT_SHADER, HERO_VESSEL_FS);
        gl.attachShader(glProgram, vs);
        gl.attachShader(glProgram, fs);
        gl.linkProgram(glProgram);
        if (!gl.getProgramParameter(glProgram, gl.LINK_STATUS)) {
          throw new Error(gl.getProgramInfoLog(glProgram) ?? 'Program link failed');
        }
        gl.useProgram(glProgram);

        glBuffer = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, glBuffer);
        gl.bufferData(
          gl.ARRAY_BUFFER,
          new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
          gl.STATIC_DRAW,
        );
        const loc = gl.getAttribLocation(glProgram, 'a');
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

        uniforms = {
          uR: gl.getUniformLocation(glProgram, 'uR'),
          uT: gl.getUniformLocation(glProgram, 'uT'),
          uL: gl.getUniformLocation(glProgram, 'uL'),
          uP: gl.getUniformLocation(glProgram, 'uP'),
        };
      } catch {
        gl = null;
        uniforms = null;
      }
    }

    setWebglUnavailable(!gl);

    const drawGlFrame = (timeSeconds: number): void => {
      if (!gl || !uniforms || canvasEl.width === 0 || canvasEl.height === 0) return;
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform2f(uniforms.uR, canvasEl.width, canvasEl.height);
      gl.uniform1f(uniforms.uT, reduced ? 0 : timeSeconds);
      gl.uniform1f(uniforms.uL, state.uL);
      gl.uniform1f(uniforms.uP, state.pour);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };

    const syncDomFromState = (): void => {
      vesselEl.style.setProperty('--lvl', `${state.cssLevelPercent}%`);
      vesselEl.style.setProperty('--pourS', String(state.pour));
      if (h1Ref.current) {
        h1Ref.current.style.setProperty('--hw', String(state.headingWidth));
      }
      if (faceSleepRef.current) {
        faceSleepRef.current.style.opacity = state.showSleepFace ? '1' : '0';
      }
      if (faceContentRef.current) {
        faceContentRef.current.style.opacity = state.showSleepFace ? '0' : '1';
      }
      if (zzRef.current) {
        zzRef.current.style.opacity = state.showZ ? '1' : '0';
      }
      for (let i = 0; i < capRefs.current.length; i++) {
        capRefs.current[i]?.classList.toggle('on', i === state.captionIndex);
      }
    };

    const updateFromScroll = (): void => {
      const rect = heroEl.getBoundingClientRect();
      const span = Math.max(heroEl.offsetHeight - window.innerHeight, 1);
      const rawProgress = -rect.top / span;
      state = computeHeroVesselState(rawProgress, reduced);
      syncDomFromState();
      if (reduced) {
        drawGlFrame(0);
      }
    };

    const sizeCanvas = (): void => {
      const rect = canvasEl.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const nextWidth = Math.max(1, Math.round(rect.width * dpr));
      const nextHeight = Math.max(1, Math.round(rect.height * dpr));
      if (canvasEl.width !== nextWidth || canvasEl.height !== nextHeight) {
        canvasEl.width = nextWidth;
        canvasEl.height = nextHeight;
      }
      if (gl) {
        gl.viewport(0, 0, canvasEl.width, canvasEl.height);
      }
      if (reduced) {
        drawGlFrame(0);
      }
    };

    let t0 = performance.now();
    const stopLoop = (): void => {
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    const frame = (now: number): void => {
      if (reduced || !inViewport || !tabVisible || !gl) {
        rafId = 0;
        return;
      }
      drawGlFrame((now - t0) / 1000);
      rafId = window.requestAnimationFrame(frame);
    };

    const syncLoop = (): void => {
      if (reduced || !inViewport || !tabVisible || !gl) {
        stopLoop();
        if (reduced) {
          drawGlFrame(0);
        }
        return;
      }
      if (rafId === 0) {
        rafId = window.requestAnimationFrame(frame);
      }
    };

    let scrollRafId = 0;
    const scheduleScrollUpdate = (): void => {
      if (scrollRafId !== 0) return;
      scrollRafId = window.requestAnimationFrame(() => {
        scrollRafId = 0;
        updateFromScroll();
      });
    };

    const resizeObserver =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(sizeCanvas) : null;
    resizeObserver?.observe(canvasEl);

    const intersectionObserver =
      typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver(
            (entries) => {
              inViewport = entries.some((entry) => entry.isIntersecting);
              syncLoop();
            },
            { threshold: 0 },
          )
        : null;
    intersectionObserver?.observe(heroEl);

    const handleVisibilityChange = (): void => {
      tabVisible = document.visibilityState !== 'hidden';
      syncLoop();
    };

    const handleReducedMotionChange = (): void => {
      reduced = prefersReducedMotion();
      t0 = performance.now();
      updateFromScroll();
      syncLoop();
    };

    sizeCanvas();
    updateFromScroll();
    syncLoop();

    window.addEventListener('scroll', scheduleScrollUpdate, { passive: true });
    window.addEventListener('resize', scheduleScrollUpdate);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    media?.addEventListener?.('change', handleReducedMotionChange);

    // Floating activity toasts (max 3 on screen, 3.2s each, skipped under reduced motion)
    let toastIndex = 0;
    const toastTimers = new Set<number>();
    const toastInterval = window.setInterval(() => {
      const box = toastsRef.current;
      if (!box || reduced || !inViewport || !tabVisible) return;
      if (state.progress > 0.95 || state.fill < 0.25) return;
      if (box.childElementCount >= 3) return;

      const pool = toastPoolRef.current;
      const label = pool[toastIndex++ % pool.length] ?? DEFAULT_TOASTS[0];
      const chip = document.createElement('span');
      chip.className = 'pour-toast';
      chip.textContent = label;
      chip.style.setProperty('--dx', `${Math.round(Math.random() * 60 - 30)}px`);
      chip.style.left = `${48 + Math.round(Math.random() * 30)}%`;
      chip.style.top = `${40 + Math.round(Math.random() * 25)}%`;
      box.appendChild(chip);

      const removeId = window.setTimeout(() => {
        chip.remove();
        toastTimers.delete(removeId);
      }, 3250);
      toastTimers.add(removeId);
    }, 1800);

    return () => {
      stopLoop();
      if (scrollRafId !== 0) {
        window.cancelAnimationFrame(scrollRafId);
      }
      window.clearInterval(toastInterval);
      for (const timerId of toastTimers) {
        window.clearTimeout(timerId);
      }
      toastTimers.clear();
      resizeObserver?.disconnect();
      intersectionObserver?.disconnect();
      window.removeEventListener('scroll', scheduleScrollUpdate);
      window.removeEventListener('resize', scheduleScrollUpdate);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      media?.removeEventListener?.('change', handleReducedMotionChange);
      if (gl && glBuffer) gl.deleteBuffer(glBuffer);
      if (gl && glProgram) gl.deleteProgram(glProgram);
    };
  }, [heroRef, h1Ref]);

  return (
    <div ref={vesselRef} className="pour-vessel">
      <div ref={toastsRef} className="pour-toasts" aria-hidden="true" />

      <svg viewBox="0 0 100 160" aria-hidden="true">
        <path d={CAT_BODY_PATH} transform="translate(0 60)" fill="var(--sand)" />
      </svg>

      <canvas
        ref={canvasRef}
        className="pour-vessel-gl"
        aria-hidden="true"
        style={webglUnavailable ? { display: 'none' } : undefined}
      />

      {webglUnavailable && (
        <div
          data-testid="hero-vessel-css-fallback"
          className="pour-vessel-cssfill"
          aria-hidden="true"
        />
      )}

      <svg viewBox="0 0 100 160" role="img" aria-label="The Pour cat filling with molten gold">
        <g
          transform="translate(0 60)"
          stroke="var(--ink)"
          fill="none"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d={CAT_BODY_PATH} strokeWidth="2.4" />
          <g ref={faceSleepRef} data-testid="hero-face-sleep">
            <path d="M30 57 H42" strokeWidth="5" />
            <path d="M58 57 H70" strokeWidth="5" />
          </g>
          <g ref={faceContentRef} data-testid="hero-face-content" style={{ opacity: 0 }}>
            <path d="M29 57 Q36 48.5 43 57" strokeWidth="5.5" />
            <path d="M57 57 Q64 48.5 71 57" strokeWidth="5.5" />
          </g>
          <path d="M45.5 66 H54.5 L50 71.5 Z" fill="var(--ink)" strokeWidth="3" />
        </g>
        <g
          ref={zzRef}
          data-testid="hero-face-z"
          fill="none"
          stroke="var(--ink)"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M84 62 H92 L84 70 H92" />
        </g>
      </svg>

      <p className="pour-vessel-cap" aria-live="polite">
        {HERO_CAPTIONS.map((caption, index) => (
          <span
            key={caption}
            ref={(el) => {
              capRefs.current[index] = el;
            }}
            className={index === 0 ? 'on' : undefined}
          >
            {caption}
          </span>
        ))}
      </p>
    </div>
  );
}
