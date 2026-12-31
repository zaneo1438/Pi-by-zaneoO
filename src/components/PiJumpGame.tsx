import { useCallback, useEffect, useRef, useState } from "react";
import { IconGamepad, IconX } from "./Icons";

const BEST_SCORE_KEY = "pi-web-ui:pi-jump-best";

type BlockTheme = "book" | "petri" | "coffee" | "terminal" | "gold";

interface Platform {
  x: number;
  y: number;
  radius: number;
  theme: BlockTheme;
  landBounce: number;
}

interface FloatingPopup {
  x: number;
  y: number;
  text: string;
  color: string;
  life: number;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  color: string;
  size: number;
  life: number;
}

interface Ripple {
  x: number;
  y: number;
  r: number;
  maxR: number;
  color: string;
  life: number;
}

function loadBestScore(): number {
  try {
    const raw = Number.parseInt(window.localStorage.getItem(BEST_SCORE_KEY) ?? "0", 10);
    return Number.isFinite(raw) && raw > 0 ? raw : 0;
  } catch {
    return 0;
  }
}

function saveBestScore(score: number): void {
  try {
    window.localStorage.setItem(BEST_SCORE_KEY, String(score));
  } catch {
    /* ignore */
  }
}

// Gentle synthesized sound effects using Web Audio API
let jumpAudioCtx: AudioContext | null = null;
function playMiniTone(freq: number, duration: number, peak = 0.055, slideTo?: number) {
  try {
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    if (!jumpAudioCtx) jumpAudioCtx = new Ctor();
    if (jumpAudioCtx.state === "suspended") void jumpAudioCtx.resume();
    const now = jumpAudioCtx.currentTime;
    const osc = jumpAudioCtx.createOscillator();
    const gain = jumpAudioCtx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(freq, now);
    if (slideTo) {
      osc.frequency.exponentialRampToValueAtTime(slideTo, now + duration);
    }
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(peak, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(jumpAudioCtx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  } catch {
    /* ignore audio errors */
  }
}

// Isometric projection: world (wx, wy) -> screen (sx, sy)
const ISO_COS = 0.866;
const ISO_SIN = 0.5;

function toIso(wx: number, wy: number): { sx: number; sy: number } {
  return {
    sx: (wx - wy) * ISO_COS,
    sy: (wx + wy) * ISO_SIN,
  };
}

const THEMES: BlockTheme[] = ["book", "petri", "coffee", "terminal"];

function pickTheme(index: number): BlockTheme {
  if (index > 0 && index % 7 === 0) return "gold";
  return THEMES[Math.floor(Math.random() * THEMES.length)];
}

export function PiJumpGame({
  streaming,
  soundEnabled,
  onClose,
}: {
  streaming: boolean;
  soundEnabled: boolean;
  onClose: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const soundRef = useRef(soundEnabled);
  const [score, setScore] = useState(0);
  const [best, setBest] = useState(loadBestScore);
  const [gameOver, setGameOver] = useState(false);

  // Dragging state for floating card
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(
    null,
  );

  useEffect(() => {
    soundRef.current = soundEnabled;
  }, [soundEnabled]);

  const gameRef = useRef({
    platforms: [] as Platform[],
    playerX: 0,
    playerY: 0,
    playerZ: 0,
    startX: 0,
    startY: 0,
    targetDirX: 0,
    targetDirY: 0,
    state: "idle" as "idle" | "charging" | "jumping" | "falling" | "over",
    charge: 0,
    jumpT: 0,
    jumpDuration: 0.42,
    jumpDist: 0,
    fallVz: 0,
    camX: 0,
    camY: 0,
    targetCamX: 0,
    targetCamY: 0,
    score: 0,
    combo: 0,
    stepCount: 0,
    popups: [] as FloatingPopup[],
    particles: [] as Particle[],
    ripples: [] as Ripple[],
    chargeTick: 0,
  });

  const spawnNextPlatform = useCallback((platforms: Platform[], stepCount: number) => {
    const last = platforms[platforms.length - 1];
    const goX = Math.random() < 0.5;
    const dist = 74 + Math.random() * 68;
    const radius = Math.max(20, 30 - Math.min(8, stepCount * 0.18) + (Math.random() * 6 - 3));
    const next: Platform = {
      x: goX ? last.x + dist : last.x,
      y: goX ? last.y : last.y - dist,
      radius,
      theme: pickTheme(stepCount + 1),
      landBounce: 0,
    };
    platforms.push(next);
    if (platforms.length > 7) {
      platforms.shift();
    }
    return next;
  }, []);

  const resetGame = useCallback(() => {
    const g = gameRef.current;
    const first: Platform = { x: 0, y: 0, radius: 30, theme: "book", landBounce: 0 };
    g.platforms = [first];
    g.stepCount = 0;
    const second = spawnNextPlatform(g.platforms, 0);
    g.playerX = 0;
    g.playerY = 0;
    g.playerZ = 0;
    g.state = "idle";
    g.charge = 0;
    g.score = 0;
    g.combo = 0;
    g.popups = [];
    g.particles = [];
    g.ripples = [];

    const midIso = toIso((first.x + second.x) * 0.5, (first.y + second.y) * 0.5);
    g.camX = midIso.sx;
    g.camY = midIso.sy;
    g.targetCamX = midIso.sx;
    g.targetCamY = midIso.sy;

    const dx = second.x - first.x;
    const dy = second.y - first.y;
    const len = Math.hypot(dx, dy) || 1;
    g.targetDirX = dx / len;
    g.targetDirY = dy / len;

    setScore(0);
    setGameOver(false);
  }, [spawnNextPlatform]);

  useEffect(() => {
    resetGame();
  }, [resetGame]);

  const startCharge = useCallback(() => {
    const g = gameRef.current;
    if (g.state === "over") {
      resetGame();
      return;
    }
    if (g.state !== "idle") return;
    g.state = "charging";
    g.charge = 0;
    g.chargeTick = 0;
  }, [resetGame]);

  const releaseJump = useCallback(() => {
    const g = gameRef.current;
    if (g.state !== "charging") return;
    const power = Math.max(0.08, Math.min(1.25, g.charge));
    g.state = "jumping";
    g.startX = g.playerX;
    g.startY = g.playerY;
    g.jumpDist = power * 175;
    g.jumpT = 0;
    g.jumpDuration = 0.34 + power * 0.14;
    g.charge = 0;
    if (soundRef.current) {
      playMiniTone(340, 0.14, 0.045, 540);
    }
  }, []);

  // Keyboard Space support (only when user isn't typing in a text input)
  useEffect(() => {
    const isTypingTarget = (el: EventTarget | null) => {
      if (!(el instanceof HTMLElement)) return false;
      const tag = el.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== "Space" || isTypingTarget(e.target)) return;
      e.preventDefault();
      if (!e.repeat) startCharge();
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code !== "Space" || isTypingTarget(e.target)) return;
      e.preventDefault();
      releaseJump();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [startCharge, releaseJump]);

  // Main 60fps Canvas loop
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let raf = 0;
    let lastTime = performance.now();

    const drawIsoCylinder = (
      cx: number,
      cy: number,
      r: number,
      height: number,
      theme: BlockTheme,
    ) => {
      const rx = r;
      const ry = r * 0.56;

      let topColor = "#faf7f0";
      let sideColor = "#d7cfc0";
      let rimColor = "#c96442";
      if (theme === "book") {
        topColor = "#f5f0e5";
        sideColor = "#c96442";
        rimColor = "#a84e30";
      } else if (theme === "petri") {
        topColor = "#e7f1ea";
        sideColor = "#7ca98c";
        rimColor = "#538063";
      } else if (theme === "coffee") {
        topColor = "#efe8dc";
        sideColor = "#8d6b53";
        rimColor = "#4b3425";
      } else if (theme === "terminal") {
        topColor = "#2c2b31";
        sideColor = "#1b1a1f";
        rimColor = "#d97757";
      } else if (theme === "gold") {
        topColor = "#fbe7b2";
        sideColor = "#d4943a";
        rimColor = "#b5741e";
      }

      // Drop shadow
      ctx.save();
      ctx.fillStyle = "rgba(20, 18, 15, 0.18)";
      ctx.beginPath();
      ctx.ellipse(cx + 4, cy + height + 5, rx * 1.02, ry * 1.02, 0, 0, Math.PI * 2);
      ctx.fill();

      // Side body
      ctx.fillStyle = sideColor;
      ctx.beginPath();
      ctx.ellipse(cx, cy + height, rx, ry, 0, 0, Math.PI);
      ctx.lineTo(cx - rx, cy);
      ctx.ellipse(cx, cy, rx, ry, 0, Math.PI, 0, true);
      ctx.closePath();
      ctx.fill();

      // Top face
      ctx.fillStyle = topColor;
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = rimColor;
      ctx.lineWidth = 1.4;
      ctx.stroke();

      // Decorative motif & center bullseye dot
      if (theme === "coffee") {
        ctx.fillStyle = "#4b3425";
        ctx.beginPath();
        ctx.ellipse(cx, cy, rx * 0.62, ry * 0.62, 0, 0, Math.PI * 2);
        ctx.fill();
      } else if (theme === "petri") {
        ctx.strokeStyle = "rgba(83, 128, 99, 0.45)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.ellipse(cx, cy, rx * 0.66, ry * 0.66, 0, 0, Math.PI * 2);
        ctx.stroke();
      } else if (theme === "gold") {
        ctx.fillStyle = "#b5741e";
        ctx.font = "bold 12px Georgia, serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("π", cx, cy);
      }

      if (theme !== "gold") {
        ctx.fillStyle = theme === "terminal" || theme === "coffee" ? "#efb59d" : "rgba(201, 100, 66, 0.5)";
        ctx.beginPath();
        ctx.ellipse(cx, cy, 3.2, 1.9, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    };

    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;
      const g = gameRef.current;

      // Update camera smoothly
      g.camX += (g.targetCamX - g.camX) * Math.min(1, dt * 7.5);
      g.camY += (g.targetCamY - g.camY) * Math.min(1, dt * 7.5);

      // Update charging
      if (g.state === "charging") {
        g.charge = Math.min(1.25, g.charge + dt * 0.92);
        g.chargeTick += dt;
        if (g.chargeTick > 0.09) {
          g.chargeTick = 0;
          const pIso = toIso(g.playerX, g.playerY);
          const angle = Math.random() * Math.PI * 2;
          const dist = 16 + Math.random() * 12;
          g.particles.push({
            x: pIso.sx + Math.cos(angle) * dist,
            y: pIso.sy + Math.sin(angle) * dist * 0.6,
            vx: -Math.cos(angle) * 34,
            vy: -Math.sin(angle) * 20 - 12,
            color: "#d97757",
            size: 2.2,
            life: 0.35,
          });
          if (soundRef.current) {
            playMiniTone(240 + g.charge * 280, 0.05, 0.02);
          }
        }
      }

      // Update jumping
      if (g.state === "jumping") {
        g.jumpT += dt / g.jumpDuration;
        if (g.jumpT >= 1) {
          g.jumpT = 1;
          g.playerX = g.startX + g.targetDirX * g.jumpDist;
          g.playerY = g.startY + g.targetDirY * g.jumpDist;
          g.playerZ = 0;

          const currentPlat = g.platforms[g.platforms.length - 2];
          const targetPlat = g.platforms[g.platforms.length - 1];
          const distToTarget = Math.hypot(g.playerX - targetPlat.x, g.playerY - targetPlat.y);
          const distToCurrent = Math.hypot(g.playerX - currentPlat.x, g.playerY - currentPlat.y);

          if (distToTarget <= targetPlat.radius) {
            // Landed on target platform!
            g.state = "idle";
            targetPlat.landBounce = 1;
            g.stepCount += 1;
            const isPerfect = distToTarget <= 8.5;
            const isGold = targetPlat.theme === "gold";

            let gained = 1;
            if (isPerfect) {
              g.combo += 1;
              gained = g.combo * 2;
            } else {
              g.combo = 0;
            }
            if (isGold) gained += 3;

            g.score += gained;
            setScore(g.score);
            setBest((prev) => {
              if (g.score > prev) {
                saveBestScore(g.score);
                return g.score;
              }
              return prev;
            });

            const landIso = toIso(g.playerX, g.playerY);
            g.popups.push({
              x: landIso.sx,
              y: landIso.sy - 28,
              text: isPerfect
                ? `完美中心 +${gained}`
                : isGold
                  ? `黄金台 +${gained}`
                  : `+${gained}`,
              color: isPerfect || isGold ? "#d97757" : "#6f6a61",
              life: 0.95,
            });

            g.ripples.push({
              x: landIso.sx,
              y: landIso.sy,
              r: 6,
              maxR: isPerfect ? 38 : 22,
              color: isPerfect ? "#d97757" : "rgba(201,100,66,0.5)",
              life: 1,
            });

            if (isPerfect || isGold) {
              for (let i = 0; i < 12; i += 1) {
                const a = (Math.PI * 2 * i) / 12;
                g.particles.push({
                  x: landIso.sx,
                  y: landIso.sy - 6,
                  vx: Math.cos(a) * (45 + Math.random() * 35),
                  vy: Math.sin(a) * 25 - 38,
                  color: i % 2 === 0 ? "#d97757" : "#e2a94b",
                  size: 2.8,
                  life: 0.55,
                });
              }
            }

            if (soundRef.current) {
              if (isPerfect) {
                playMiniTone(523.25 + Math.min(400, g.combo * 65), 0.18, 0.06, 784);
              } else {
                playMiniTone(392, 0.1, 0.045);
              }
            }

            // Spawn next platform & aim camera
            const nextPlat = spawnNextPlatform(g.platforms, g.stepCount);
            const midIso = toIso(
              (targetPlat.x + nextPlat.x) * 0.5,
              (targetPlat.y + nextPlat.y) * 0.5,
            );
            g.targetCamX = midIso.sx;
            g.targetCamY = midIso.sy;
            const dx = nextPlat.x - g.playerX;
            const dy = nextPlat.y - g.playerY;
            const len = Math.hypot(dx, dy) || 1;
            g.targetDirX = dx / len;
            g.targetDirY = dy / len;
          } else if (distToCurrent <= currentPlat.radius) {
            // Short hop — still on current platform!
            g.state = "idle";
            currentPlat.landBounce = 0.6;
            const target = g.platforms[g.platforms.length - 1];
            const dx = target.x - g.playerX;
            const dy = target.y - g.playerY;
            const len = Math.hypot(dx, dy) || 1;
            g.targetDirX = dx / len;
            g.targetDirY = dy / len;
          } else {
            // Missed! Fall off
            g.state = "falling";
            g.fallVz = -30;
            if (soundRef.current) {
              playMiniTone(260, 0.26, 0.05, 140);
            }
          }
        } else {
          g.playerX = g.startX + g.targetDirX * g.jumpDist * g.jumpT;
          g.playerY = g.startY + g.targetDirY * g.jumpDist * g.jumpT;
          g.playerZ = Math.sin(g.jumpT * Math.PI) * (44 + g.jumpDist * 0.24);
        }
      }

      if (g.state === "falling") {
        g.fallVz -= 320 * dt;
        g.playerZ += g.fallVz * dt;
        if (g.playerZ < -55) {
          g.state = "over";
          setGameOver(true);
        }
      }

      // Platform bounce decay
      for (const p of g.platforms) {
        if (p.landBounce > 0) {
          p.landBounce = Math.max(0, p.landBounce - dt * 4.5);
        }
      }

      // Update particles, ripples, popups
      for (let i = g.particles.length - 1; i >= 0; i -= 1) {
        const pt = g.particles[i];
        pt.x += pt.vx * dt;
        pt.y += pt.vy * dt;
        pt.vy += 90 * dt;
        pt.life -= dt;
        if (pt.life <= 0) g.particles.splice(i, 1);
      }

      for (let i = g.ripples.length - 1; i >= 0; i -= 1) {
        const rp = g.ripples[i];
        rp.life -= dt * 2.1;
        rp.r = rp.maxR * (1 - Math.max(0, rp.life));
        if (rp.life <= 0) g.ripples.splice(i, 1);
      }

      for (let i = g.popups.length - 1; i >= 0; i -= 1) {
        const pp = g.popups[i];
        pp.y -= 26 * dt;
        pp.life -= dt;
        if (pp.life <= 0) g.popups.splice(i, 1);
      }

      // ---------------- Render ----------------
      const dpr = window.devicePixelRatio || 1;
      const w = 304;
      const h = 260;
      if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
        canvas.width = w * dpr;
        canvas.height = h * dpr;
      }
      ctx.save();
      ctx.scale(dpr, dpr);

      // Warm paper canvas background with subtle dot grid
      const isLight = document.documentElement.getAttribute("data-theme") === "light";
      ctx.fillStyle = isLight ? "#efe8da" : "#1b1a1e";
      ctx.fillRect(0, 0, w, h);

      ctx.fillStyle = isLight ? "rgba(38,34,28,0.06)" : "rgba(255,248,240,0.05)";
      const gridStep = 22;
      const offX = ((-g.camX % gridStep) + gridStep) % gridStep;
      const offY = ((-g.camY % gridStep) + gridStep) % gridStep;
      for (let gx = offX; gx < w; gx += gridStep) {
        for (let gy = offY; gy < h; gy += gridStep) {
          ctx.fillRect(gx, gy, 1.3, 1.3);
        }
      }

      const originX = w * 0.5 - g.camX;
      const originY = h * 0.58 - g.camY;

      // Sort platforms back-to-front by isometric Y
      const sorted = [...g.platforms].sort(
        (a, b) => toIso(a.x, a.y).sy - toIso(b.x, b.y).sy,
      );

      for (const plat of sorted) {
        const iso = toIso(plat.x, plat.y);
        const bounceOffset = Math.sin(plat.landBounce * Math.PI) * 3.5;
        drawIsoCylinder(
          originX + iso.sx,
          originY + iso.sy + bounceOffset,
          plat.radius,
          16,
          plat.theme,
        );
      }

      // Ripples
      for (const rp of g.ripples) {
        ctx.save();
        ctx.globalAlpha = Math.max(0, rp.life);
        ctx.strokeStyle = rp.color;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.ellipse(originX + rp.x, originY + rp.y, rp.r, rp.r * 0.56, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // Player shadow + cute bouncy π pawn
      const pIso = toIso(g.playerX, g.playerY);
      const px = originX + pIso.sx;
      const py = originY + pIso.sy;

      if (g.playerZ >= 0) {
        const shadowScale = Math.max(0.35, 1 - g.playerZ / 130);
        ctx.fillStyle = "rgba(0, 0, 0, 0.22)";
        ctx.beginPath();
        ctx.ellipse(px, py + 2, 9 * shadowScale, 5 * shadowScale, 0, 0, Math.PI * 2);
        ctx.fill();
      }

      // Charge ring
      if (g.state === "charging") {
        const pct = Math.min(1, g.charge / 1.25);
        ctx.strokeStyle = "#d97757";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.ellipse(px, py + 1, 13 + pct * 9, (13 + pct * 9) * 0.56, 0, 0, Math.PI * 2 * pct);
        ctx.stroke();
      }

      // Character squish & flip
      const squish = g.state === "charging" ? Math.min(0.38, g.charge * 0.3) : 0;
      const scaleX = 1 + squish * 0.55;
      const scaleY = 1 - squish;
      const rot = g.state === "jumping" ? g.jumpT * Math.PI * 2 : 0;

      ctx.save();
      ctx.translate(px, py - g.playerZ - 11 * scaleY);
      ctx.rotate(rot);
      ctx.scale(scaleX, scaleY);

      // Little terracotta π mascot body
      const grad = ctx.createLinearGradient(-10, -12, 10, 12);
      grad.addColorStop(0, "#e38464");
      grad.addColorStop(1, "#b95433");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.roundRect(-10, -12, 20, 22, 7);
      ctx.fill();
      ctx.strokeStyle = "#faf9f5";
      ctx.lineWidth = 1.2;
      ctx.stroke();

      ctx.fillStyle = "#faf9f5";
      ctx.font = "bold 13px Georgia, serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("π", 0, -0.5);
      ctx.restore();

      // Particles
      for (const pt of g.particles) {
        ctx.save();
        ctx.globalAlpha = Math.max(0, Math.min(1, pt.life * 2.5));
        ctx.fillStyle = pt.color;
        ctx.beginPath();
        ctx.arc(originX + pt.x, originY + pt.y, pt.size, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // Floating score popups
      for (const pp of g.popups) {
        ctx.save();
        ctx.globalAlpha = Math.max(0, Math.min(1, pp.life * 1.4));
        ctx.fillStyle = pp.color;
        ctx.font = "600 12px system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(pp.text, originX + pp.x, originY + pp.y);
        ctx.restore();
      }

      ctx.restore();
      raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [spawnNextPlatform]);

  // Dragging floating game window by its header
  const handleHeaderMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button")) return;
    const card = e.currentTarget.parentElement;
    if (!card) return;
    const rect = card.getBoundingClientRect();
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: rect.left,
      origY: rect.top,
    };
    const onMove = (ev: MouseEvent) => {
      if (!dragRef.current) return;
      const nx = Math.max(8, Math.min(window.innerWidth - 330, dragRef.current.origX + (ev.clientX - dragRef.current.startX)));
      const ny = Math.max(8, Math.min(window.innerHeight - 380, dragRef.current.origY + (ev.clientY - dragRef.current.startY)));
      setPos({ x: nx, y: ny });
    };
    const onUp = () => {
      dragRef.current = null;
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  return (
    <div
      className="pi-jump-card"
      style={pos ? { left: `${pos.x}px`, top: `${pos.y}px`, right: "auto", bottom: "auto" } : undefined}
      role="dialog"
      aria-label="π 跳跳乐小游戏"
    >
      <div className="pi-jump-head" onMouseDown={handleHeaderMouseDown}>
        <div className="pi-jump-title">
          <IconGamepad size={15} />
          <span>π 跳跳乐</span>
          <span className={`pi-jump-ai-badge ${streaming ? "busy" : "done"}`}>
            {streaming ? "AI 思考中…" : "✓ 回复已就绪"}
          </span>
        </div>
        <button
          type="button"
          className="pi-jump-close"
          onClick={onClose}
          title="收起小游戏"
          aria-label="收起小游戏"
        >
          <IconX size={14} />
        </button>
      </div>

      <div className="pi-jump-scores">
        <div className="pi-jump-stat">
          <span className="pi-jump-stat-label">本局得分</span>
          <span className="pi-jump-stat-val">{score}</span>
        </div>
        <div className="pi-jump-stat">
          <span className="pi-jump-stat-label">历史最高</span>
          <span className="pi-jump-stat-val best">{best}</span>
        </div>
      </div>

      <div className="pi-jump-stage">
        <canvas
          ref={canvasRef}
          className="pi-jump-canvas"
          onMouseDown={(e) => {
            if (e.button === 0) startCharge();
          }}
          onMouseUp={() => releaseJump()}
          onMouseLeave={() => releaseJump()}
          onTouchStart={(e) => {
            e.preventDefault();
            startCharge();
          }}
          onTouchEnd={(e) => {
            e.preventDefault();
            releaseJump();
          }}
        />
        {gameOver && (
          <div className="pi-jump-overlay">
            <div className="pi-jump-over-title">差一点点！</div>
            <div className="pi-jump-over-sub">本次跳了 {score} 分</div>
            <button type="button" className="btn btn-primary pi-jump-retry" onClick={resetGame}>
              再来一局
            </button>
          </div>
        )}
      </div>

      <div className="pi-jump-foot">
        按住画面或空格键蓄力，松开起跳 · 跳中靶心连击翻倍
      </div>
    </div>
  );
}
