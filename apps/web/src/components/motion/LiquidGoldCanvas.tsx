'use client';

import { useEffect, useRef } from 'react';
import { useTheme } from '@/components/ThemeProvider';

export interface LiquidGoldCanvasProps {
  readonly className?: string;
  readonly variant?: 'hero' | 'launch';
}

const VERTEX_SHADER = /* glsl */ `
  uniform float uTime;
  uniform vec2 uPointer;
  varying vec2 vUv;
  varying float vElevation;

  void main() {
    vUv = uv;
    vec3 pos = position;

    float waveA = sin(pos.x * 1.45 + uTime * 0.55) * cos(pos.y * 1.25 + uTime * 0.35);
    float waveB = sin((pos.x * 2.1 - pos.y * 1.7) + uTime * 0.72) * 0.45;
    float pointerDist = distance(uv, uPointer);
    float ripple = exp(-pointerDist * 3.4) * sin(pointerDist * 10.0 - uTime * 1.8) * 0.14;

    float elevation = (waveA * 0.28 + waveB * 0.16 + ripple);
    pos.z += elevation;
    vElevation = elevation;

    gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uDark;
  varying vec2 vUv;
  varying float vElevation;

  void main() {
    float crest = smoothstep(-0.28, 0.42, vElevation);
    float sheen = pow(max(0.0, crest), 2.4);

    // Light Porcelain & Brushed Gold silk palette
    vec3 lightBase = vec3(0.969, 0.961, 0.941);
    vec3 lightWarm = vec3(0.955, 0.892, 0.768);
    vec3 lightGold = vec3(0.894, 0.620, 0.145);

    // Dark Obsidian & Molten Gold silk palette
    vec3 darkBase = vec3(0.055, 0.055, 0.068);
    vec3 darkWarm = vec3(0.160, 0.120, 0.060);
    vec3 darkGold = vec3(0.950, 0.700, 0.180);

    vec3 baseCol = mix(lightBase, darkBase, uDark);
    vec3 midCol = mix(lightWarm, darkWarm, uDark);
    vec3 hiCol = mix(lightGold, darkGold, uDark);

    vec3 color = mix(baseCol, midCol, smoothstep(0.05, 0.72, crest));
    color = mix(color, hiCol, sheen * mix(0.42, 0.62, uDark));

    // Soft radial vignette so the ribbon melts cleanly into surrounding surfaces
    float edgeFade = smoothstep(0.0, 0.24, vUv.x) * smoothstep(1.0, 0.76, vUv.x)
      * smoothstep(0.0, 0.28, vUv.y) * smoothstep(1.0, 0.72, vUv.y);
    float alpha = edgeFade * mix(0.58, 0.72, uDark);

    gl_FragColor = vec4(color, alpha);
  }
`;

/** Ambient Three.js WebGL liquid-gold silk ribbon with pointer parallax, visibility pause, and reduced-motion guard. */
export function LiquidGoldCanvas({ className = '', variant = 'hero' }: LiquidGoldCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const darkUniformRef = useRef<number>(0);
  const { theme } = useTheme();

  useEffect(() => {
    darkUniformRef.current = theme === 'dark' ? 1 : 0;
  }, [theme]);

  useEffect(() => {
    const container = containerRef.current;
    if (
      !container ||
      typeof window === 'undefined' ||
      (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent))
    ) {
      return;
    }

    const reducedMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let cancelled = false;
    let rafId = 0;
    let cleanupFn: (() => void) | null = null;

    void (async () => {
      try {
        const THREE = await import('three');
        if (cancelled || !container) return;

        const width = Math.max(container.clientWidth, 320);
        const height = Math.max(container.clientHeight, 180);

        const renderer = new THREE.WebGLRenderer({
          alpha: true,
          antialias: true,
          powerPreference: 'low-power',
        });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
        renderer.setSize(width, height, false);
        renderer.domElement.style.width = '100%';
        renderer.domElement.style.height = '100%';
        renderer.domElement.style.display = 'block';
        container.innerHTML = '';
        container.appendChild(renderer.domElement);

        const scene = new THREE.Scene();
        const camera = new THREE.PerspectiveCamera(42, width / height, 0.1, 20);
        camera.position.set(0, 0, variant === 'hero' ? 3.2 : 3.6);

        const uniforms = {
          uTime: { value: 0 },
          uPointer: { value: new THREE.Vector2(0.55, 0.5) },
          uDark: { value: darkUniformRef.current },
        };

        const planeGeo = new THREE.PlaneGeometry(7.2, 3.6, 56, 28);
        const planeMat = new THREE.ShaderMaterial({
          vertexShader: VERTEX_SHADER,
          fragmentShader: FRAGMENT_SHADER,
          uniforms,
          transparent: true,
          depthWrite: false,
        });
        const ribbon = new THREE.Mesh(planeGeo, planeMat);
        ribbon.rotation.x = -0.34;
        ribbon.rotation.z = variant === 'hero' ? -0.1 : 0.08;
        scene.add(ribbon);

        // Subtle floating molten-gold dust motes
        const moteCount = variant === 'hero' ? 36 : 22;
        const positions = new Float32Array(moteCount * 3);
        for (let i = 0; i < moteCount; i += 1) {
          positions[i * 3] = (Math.sin(i * 12.9898) * 0.5) * 6.4;
          positions[i * 3 + 1] = (Math.cos(i * 78.233) * 0.5) * 2.8;
          positions[i * 3 + 2] = ((i % 7) / 7 - 0.5) * 1.1;
        }
        const moteGeo = new THREE.BufferGeometry();
        moteGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        const moteMat = new THREE.PointsMaterial({
          color: 0xd99116,
          size: 0.032,
          transparent: true,
          opacity: 0.42,
          depthWrite: false,
        });
        const motes = new THREE.Points(moteGeo, moteMat);
        scene.add(motes);

        const targetPointer = { x: 0.55, y: 0.5 };
        const onPointerMove = (e: PointerEvent) => {
          const rect = container.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) return;
          targetPointer.x = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
          targetPointer.y = Math.min(1, Math.max(0, 1 - (e.clientY - rect.top) / rect.height));
        };

        const onResize = () => {
          if (!container) return;
          const w = Math.max(container.clientWidth, 320);
          const h = Math.max(container.clientHeight, 180);
          camera.aspect = w / h;
          camera.updateProjectionMatrix();
          renderer.setSize(w, h, false);
        };

        window.addEventListener('pointermove', onPointerMove, { passive: true });
        window.addEventListener('resize', onResize, { passive: true });

        const start = performance.now();
        const renderFrame = (now: number) => {
          if (cancelled) return;
          const elapsed = (now - start) / 1000;
          uniforms.uTime.value = reducedMotion ? 1.2 : elapsed;
          uniforms.uDark.value += (darkUniformRef.current - uniforms.uDark.value) * 0.08;
          uniforms.uPointer.value.x += (targetPointer.x - uniforms.uPointer.value.x) * 0.05;
          uniforms.uPointer.value.y += (targetPointer.y - uniforms.uPointer.value.y) * 0.05;

          motes.rotation.z = reducedMotion ? 0 : elapsed * 0.025;
          motes.position.y = reducedMotion ? 0 : Math.sin(elapsed * 0.35) * 0.08;
          moteMat.opacity = darkUniformRef.current > 0.5 ? 0.55 : 0.34;

          if (!document.hidden) {
            renderer.render(scene, camera);
          }
          if (!reducedMotion) {
            rafId = window.requestAnimationFrame(renderFrame);
          }
        };

        renderer.render(scene, camera);
        if (!reducedMotion) {
          rafId = window.requestAnimationFrame(renderFrame);
        }

        cleanupFn = () => {
          window.cancelAnimationFrame(rafId);
          window.removeEventListener('pointermove', onPointerMove);
          window.removeEventListener('resize', onResize);
          planeGeo.dispose();
          planeMat.dispose();
          moteGeo.dispose();
          moteMat.dispose();
          renderer.dispose();
          if (renderer.domElement.parentNode === container) {
            container.removeChild(renderer.domElement);
          }
        };
      } catch {
        // Fallback gracefully to subtle CSS gradient backdrop when WebGL is unavailable (e.g., jsdom or low-end GPU).
      }
    })();

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
      cleanupFn?.();
    };
  }, [variant]);

  return (
    <div
      ref={containerRef}
      aria-hidden="true"
      className={`pointer-events-none absolute inset-0 overflow-hidden ${className}`.trim()}
      style={{
        background:
          theme === 'dark'
            ? 'radial-gradient(ellipse 85% 65% at 72% 30%, rgba(240, 180, 41, 0.14), transparent 70%)'
            : 'radial-gradient(ellipse 85% 65% at 72% 30%, rgba(217, 145, 22, 0.12), transparent 70%)',
      }}
    />
  );
}
