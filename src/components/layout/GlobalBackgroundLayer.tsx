import React, { useEffect, useMemo, useState } from 'react';
import { loadBlob } from '../../db/database';
import { getProjectColor } from '../../lib/constants';
import {
  computeContrastScrimOpacity,
  computeCoverGlowBackground,
  DEFAULT_WALLPAPER,
  getWallpaperGradient,
  getWallpaperPreset,
  getWallpaperSolid,
  resolveIsDark,
  shouldDegradeBlurForFps,
} from '../../lib/themeWallpaper';
import { useAppStore } from '../../store/useAppStore';

export const GlobalBackgroundLayer: React.FC = () => {
  const settings = useAppStore((s) => s.settings);
  const files = useAppStore((s) => s.files);
  const projects = useAppStore((s) => s.projects);
  const openProjectId = useAppStore((s) => s.openProjectId);
  const openFileId = useAppStore((s) => s.openFileId);
  const blurDegraded = useAppStore((s) => s.blurDegraded);
  const setBlurDegraded = useAppStore((s) => s.setBlurDegraded);

  const [osPrefersDark, setOsPrefersDark] = useState<boolean>(() =>
    typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : true
  );
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => setOsPrefersDark(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const isDark = resolveIsDark(settings.themeMode, osPrefersDark);
  const wallpaper = settings.wallpaper ?? DEFAULT_WALLPAPER;

  // Keep <html> classes and meta theme-color in sync with resolved Light/Dark & blur state
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('dark', isDark);
    root.classList.toggle('sn-no-blur', blurDegraded);
    root.style.colorScheme = isDark ? 'dark' : 'light';
    const meta = document.getElementById('sn-theme-color');
    if (meta) meta.setAttribute('content', isDark ? '#0C0E11' : '#F4F1EA');
  }, [isDark, blurDegraded]);

  // Load user-uploaded custom wallpaper photo losslessly from IndexedDB
  useEffect(() => {
    let active = true;
    let url: string | null = null;
    if (wallpaper.kind === 'photo' && wallpaper.blobId) {
      void loadBlob(wallpaper.blobId).then((blob) => {
        if (!active || !blob) return;
        url = URL.createObjectURL(blob);
        setPhotoUrl(url);
      });
    } else {
      setPhotoUrl(null);
    }
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [wallpaper.kind, wallpaper.blobId]);

  // Sample cover glow color dynamically from currently open file -> open project -> most recent file
  const activeAccentHex = useMemo(() => {
    if (openFileId) {
      const f = files.find((item) => item.id === openFileId);
      if (f?.dominantColorHex) return f.dominantColorHex;
      if (f?.projectId) {
        const p = projects.find((pr) => pr.id === f.projectId);
        if (p) return getProjectColor(p.color).hex;
      }
    }
    if (openProjectId) {
      const p = projects.find((pr) => pr.id === openProjectId);
      if (p) return getProjectColor(p.color).hex;
    }
    const recent = [...files]
      .filter((f) => !f.archived)
      .sort((a, b) => b.lastOpenedAt - a.lastOpenedAt)[0];
    if (recent?.dominantColorHex) return recent.dominantColorHex;
    if (recent?.projectId) {
      const p = projects.find((pr) => pr.id === recent.projectId);
      if (p) return getProjectColor(p.color).hex;
    }
    const firstProj = projects.find((p) => !p.archived);
    if (firstProj) return getProjectColor(firstProj.color).hex;
    return '#D97706';
  }, [openFileId, openProjectId, files, projects]);

  // Adaptive FPS monitor: disable heavy glass blur automatically only if sustained low FPS occurs
  useEffect(() => {
    if (typeof window === 'undefined') return;
    let raf = 0;
    let frames = 0;
    let lowStrikes = 0;
    let windowStart = performance.now();

    const tick = (now: number) => {
      frames++;
      const elapsed = now - windowStart;
      if (elapsed >= 1200) {
        const avgFps = (frames * 1000) / elapsed;
        if (shouldDegradeBlurForFps(avgFps)) {
          lowStrikes++;
          if (lowStrikes >= 3) {
            setBlurDegraded(true);
            return;
          }
        } else {
          lowStrikes = 0;
        }
        frames = 0;
        windowStart = now;
      }
      raf = window.requestAnimationFrame(tick);
    };

    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    if (!reducedMotion && !blurDegraded) {
      raf = window.requestAnimationFrame(tick);
    }
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, [blurDegraded, setBlurDegraded]);

  let backgroundStyle: React.CSSProperties = {};
  let wallpaperIsLight = !isDark;
  let imageUrl: string | null = null;

  if (wallpaper.kind === 'solid') {
    const s = getWallpaperSolid(wallpaper.solidHex);
    backgroundStyle = { backgroundColor: s.hex };
    wallpaperIsLight = !s.isDarkSurface;
  } else if (wallpaper.kind === 'gradient') {
    const g = getWallpaperGradient(wallpaper.gradientId);
    backgroundStyle = { backgroundImage: g.css };
    wallpaperIsLight = !g.isDarkSurface;
  } else if (wallpaper.kind === 'preset') {
    const preset = getWallpaperPreset(wallpaper.presetId);
    imageUrl = preset.url;
    wallpaperIsLight = !preset.isDarkSurface;
    backgroundStyle = { backgroundColor: isDark ? '#0C0E11' : '#F4F1EA' };
  } else if (wallpaper.kind === 'photo' && photoUrl) {
    imageUrl = photoUrl;
    wallpaperIsLight = false;
    backgroundStyle = { backgroundColor: isDark ? '#0C0E11' : '#F4F1EA' };
  } else {
    backgroundStyle = {
      backgroundImage: computeCoverGlowBackground(activeAccentHex, isDark),
      backgroundColor: isDark ? '#0C0E11' : '#F4F1EA',
    };
    wallpaperIsLight = !isDark;
  }

  const scrimOpacity = computeContrastScrimOpacity(wallpaper, isDark, wallpaperIsLight);
  const blurPx = blurDegraded ? 0 : Math.min(32, Math.max(0, wallpaper.blur || 0));

  return (
    <div
      data-testid="global-background-layer"
      aria-hidden="true"
      className="fixed inset-0 z-0 pointer-events-none overflow-hidden transition-colors duration-300"
      style={backgroundStyle}
    >
      {imageUrl && (
        <img
          src={imageUrl}
          alt=""
          className="absolute inset-0 w-full h-full object-cover select-none"
          style={{
            filter: blurPx > 0 ? `blur(${blurPx}px)` : undefined,
            transform: blurPx > 0 ? 'scale(1.06)' : undefined,
          }}
        />
      )}

      {/* Subtle ambient glow overlay even over photos/presets when using cover glow */}
      {wallpaper.kind !== 'coverGlow' && blurPx > 0 && !imageUrl && (
        <div
          className="absolute inset-0"
          style={{ backdropFilter: `blur(${blurPx}px)` }}
        />
      )}

      {/* Dim & Auto-Contrast scrim */}
      <div
        className="absolute inset-0 transition-opacity duration-200"
        style={{
          backgroundColor: isDark
            ? `rgba(8, 10, 14, ${scrimOpacity})`
            : `rgba(250, 248, 243, ${scrimOpacity})`,
        }}
      />
    </div>
  );
};
