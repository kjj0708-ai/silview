import React, { useState, useCallback, useEffect, useRef } from 'react';
import type { DesktopLibrary } from './desktop';
import { useViewerFullscreen } from './useViewerFullscreen';
import { createDialogue, drawRegion, fitDialogue, isCover, type RegionTool } from './regionTool';
import { motion, AnimatePresence } from 'motion/react';
import * as fabric from 'fabric';
import {
  RotateCw, RotateCcw, ZoomIn, ZoomOut,
  ChevronLeft, ChevronRight, X, Image as LucideImage,
  Upload, Trash2, Download, FlipHorizontal,
  Edit3, Square, Circle, Type, Minus, Crop, Save,
  Check, Undo, Monitor, Grid, FolderOpen, MoveRight, ExternalLink, Droplet, Settings, Printer,
  ArrowDownAZ, ArrowUpAZ, Maximize, Minimize, RectangleHorizontal
} from 'lucide-react';

interface ViewerFile {
  id: string;
  url: string;
  name: string;
  size: number;
}

const DEFAULT_VIEWER_ZOOM = 1;
const IMAGE_FILE_PATTERN = /\.(jpe?g|png|gif|webp|svg|heic|heif|bmp|tiff|avif)$/i;
const FOLDER_HANDLE_DB_NAME = 'silview-file-access';
const FOLDER_HANDLE_STORE_NAME = 'handles';
const FOLDER_HANDLE_KEY = 'last-image-folder';
const FOLDER_HANDLES_KEY = 'connected-image-folders';

function isImageFile(file: File) {
  return file.type?.startsWith('image/') || IMAGE_FILE_PATTERN.test(file.name) || file.type === '';
}

function openFolderHandleDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) {
      reject(new Error('IndexedDB is not available'));
      return;
    }
    const request = window.indexedDB.open(FOLDER_HANDLE_DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(FOLDER_HANDLE_STORE_NAME);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Could not open IndexedDB'));
  });
}

async function saveFolderHandle(handle: any) {
  try {
    const savedHandles = await readFolderHandles();
    const otherHandles: any[] = [];
    for (const savedHandle of savedHandles) {
      try {
        if (typeof savedHandle?.isSameEntry === 'function' && await savedHandle.isSameEntry(handle)) continue;
      } catch { /* 이전 폴더가 삭제되어도 새 폴더는 저장합니다. */ }
      otherHandles.push(savedHandle);
    }
    const db = await openFolderHandleDb();
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(FOLDER_HANDLE_STORE_NAME, 'readwrite');
      transaction.objectStore(FOLDER_HANDLE_STORE_NAME).put(handle, FOLDER_HANDLE_KEY);
      transaction.objectStore(FOLDER_HANDLE_STORE_NAME).put([...otherHandles, handle].slice(-20), FOLDER_HANDLES_KEY);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error('Could not save folder handle'));
    });
    db.close();
  } catch {
    // 폴더 저장은 편의 기능이므로 IndexedDB가 막힌 환경에서도 파일 열기는 계속합니다.
  }
}

async function readFolderHandle(): Promise<any | null> {
  try {
    const db = await openFolderHandleDb();
    const handle = await new Promise<any | null>((resolve, reject) => {
      const transaction = db.transaction(FOLDER_HANDLE_STORE_NAME, 'readonly');
      const request = transaction.objectStore(FOLDER_HANDLE_STORE_NAME).get(FOLDER_HANDLE_KEY);
      request.onsuccess = () => resolve(request.result ?? null);
      request.onerror = () => reject(request.error ?? new Error('Could not read folder handle'));
    });
    db.close();
    return handle;
  } catch {
    return null;
  }
}

async function readFolderHandles(): Promise<any[]> {
  try {
    const db = await openFolderHandleDb();
    const handles = await new Promise<any[]>((resolve, reject) => {
      const transaction = db.transaction(FOLDER_HANDLE_STORE_NAME, 'readonly');
      const request = transaction.objectStore(FOLDER_HANDLE_STORE_NAME).get(FOLDER_HANDLES_KEY);
      request.onsuccess = () => resolve(Array.isArray(request.result) ? request.result : []);
      request.onerror = () => reject(request.error ?? new Error('Could not read folder handles'));
    });
    db.close();
    if (handles.length) return handles;
    const legacyHandle = await readFolderHandle();
    return legacyHandle ? [legacyHandle] : [];
  } catch {
    const legacyHandle = await readFolderHandle();
    return legacyHandle ? [legacyHandle] : [];
  }
}

async function hasReadPermission(handle: any) {
  if (!handle) return false;
  try {
    if (typeof handle.queryPermission !== 'function') return true;
    return await handle.queryPermission({ mode: 'read' }) === 'granted';
  } catch {
    return false;
  }
}

interface DirectoryImageEntry {
  file: File;
  handle: any;
}

async function collectDirectoryImages(directory: any): Promise<DirectoryImageEntry[]> {
  const entries: DirectoryImageEntry[] = [];

  const collect = async (handle: any): Promise<void> => {
    for await (const entry of handle.values()) {
      if (entry.kind === 'file') {
        const file = await entry.getFile();
        if (isImageFile(file)) entries.push({ file, handle: entry });
      } else if (entry.kind === 'directory') {
        await collect(entry);
      }
    }
  };

  await collect(directory);
  return entries;
}

async function containsLaunchedFile(directory: any, launchedHandle: any): Promise<boolean> {
  for await (const entry of directory.values()) {
    if (entry.kind === 'file' && entry.name === launchedHandle.name) {
      try {
        if (await entry.isSameEntry(launchedHandle)) return true;
      } catch { /* 접근할 수 없는 항목은 건너뜁니다. */ }
    }
    if (entry.kind === 'directory' && await containsLaunchedFile(entry, launchedHandle)) return true;
  }
  return false;
}

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// ── 초실행관 배너 컴포넌트 ────────────────────────────────────
function ChoshgBanner() {
  const [posts, setPosts] = useState<{ title: string; link: string }[]>([]);
  const [idx, setIdx] = useState(0);

  useEffect(() => {
    fetch('https://us-central1-quick-prompt-kjj.cloudfunctions.net/getRss')
      .then(r => r.text())
      .then(text => {
        const xml = new DOMParser().parseFromString(text, 'application/xml');
        const items = Array.from(xml.querySelectorAll('item')).slice(0, 20).map(e => ({
          title: e.querySelector('title')?.textContent?.trim() || '게시물',
          link: e.querySelector('link')?.textContent?.trim() || 'https://choshg.com',
        }));
        setPosts(items);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (posts.length <= 4) return;
    const t = setInterval(() => setIdx(p => (p + 4) % posts.length), 5000);
    return () => clearInterval(t);
  }, [posts.length]);

  const visible = posts.length ? [0, 1].map(i => posts[(idx + i) % posts.length]) : [];

  return (
    <div className="flex-shrink-0 bg-white border-t border-gray-100 flex items-center px-4" style={{ height: 76 }}>
      {!posts.length ? (
        <span className="text-[11px] text-gray-400">게시물 로딩 중…</span>
      ) : (
        <div className="flex-1 min-w-0 flex flex-col gap-1">
          <span className="text-[11px] font-bold text-indigo-500">초실행관의 업무 치트키</span>
          {visible.map((p, i) => (
            <a key={i} href={p.link} target="_blank" rel="noopener noreferrer"
              className="flex items-center gap-1 min-w-0 group" style={{ textDecoration: 'none' }}>
              <span className="text-[11px] text-gray-400 flex-shrink-0">▸</span>
              <span className="text-[13px] font-medium text-gray-700 truncate group-hover:text-indigo-500 transition-colors">
                {p.title}
              </span>
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

export default function App() {
  const desktop = window.silviewDesktop;
  const [desktopVersion, setDesktopVersion] = useState('');
  const [desktopError, setDesktopError] = useState<string | null>(null);
  const desktopRevisionRef = useRef(-1);
  const [files, setFiles] = useState<ViewerFile[]>([]);
  const [currentIndex, setCurrentIndex] = useState<number | null>(null);
  const [zoom, setZoom] = useState(DEFAULT_VIEWER_ZOOM);
  const [rotation, setRotation] = useState(0);
  const [flip, setFlip] = useState(false);
  const [isMobile, setIsMobile] = useState(() => window.innerWidth < 768);
  const [showGallery, setShowGallery] = useState(true);
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('asc');
  const [isDragging, setIsDragging] = useState(false);
  const [position, setPosition] = useState({ x: 0, y: 0 });
  const [isEditing, setIsEditing] = useState(false);
  const [brushColor, setBrushColor] = useState('#3b82f6');
  const [isDashed, setIsDashed] = useState(false);
  const [showFileMenu, setShowFileMenu] = useState(false);
  const [linkedFolderName, setLinkedFolderName] = useState<string | null>(null);
  const [folderResumeIssue, setFolderResumeIssue] = useState<'permission' | 'select-folder' | 'wrong-folder' | null>(null);
  const [showInstallInfo, setShowInstallInfo] = useState(false);
  const [undoHistory, setUndoHistory] = useState<string[]>([]);
  const [selectedObject, setSelectedObject] = useState<fabric.Object | null>(null);
  const [editorZoom, setEditorZoom] = useState(1);
  const [deferredPrompt, setDeferredPrompt] = useState<any>(null);
  const [isInstallable, setIsInstallable] = useState(false);
  const [resizeWidth, setResizeWidth] = useState(0);
  const [resizeHeight, setResizeHeight] = useState(0);
  const [maintainAspect, setMaintainAspect] = useState(true);
  const [regionTool, setRegionTool] = useState<RegionTool | null>(null);
  const [initialDistance, setInitialDistance] = useState<number | null>(null);
  const [initialZoom, setInitialZoom] = useState<number>(1);

  const containerRef = useRef<HTMLDivElement>(null);
  const { fullscreen, idle, toggleFullscreen, showControls } = useViewerFullscreen(
    containerRef, currentIndex !== null && !isEditing && !showInstallInfo
  );
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const regionCleanupRef = useRef<(() => void) | null>(null);
  const restoringRef = useRef(false);
  const fabricCanvasRef = useRef<fabric.Canvas | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const launchedFileHandleRef = useRef<any>(null);
  // 생성한 blob URL 추적 (언마운트 시 정리)
  const blobUrlsRef = useRef<Set<string>>(new Set());
  // Fix: store cleanup so we can remove keydown listener when editor closes
  const editorCleanupRef = useRef<(() => void) | null>(null);
  // Fix: keep undoHistory accessible in stale closures inside editor useEffect
  const undoHistoryRef = useRef<string[]>([]);
  useEffect(() => { undoHistoryRef.current = undoHistory; }, [undoHistory]);

  // 크롬 확장프로그램 연동 (패널 iframe + 새 탭 모두 window.postMessage로 통일)
  useEffect(() => {
    if (desktop) return;
    const fromExt = new URLSearchParams(window.location.search).get('from_ext');

    // 이미지 수신 — ts로 중복 방지하며 여러 장 누적
    const processedTs = new Set<number>();
    const onExtMessage = async (event: MessageEvent) => {
      if (event.data?.type !== 'SILVIEW_EXT_IMAGE') return;
      const data = event.data.payload as { dataUrl?: string; url?: string; name: string; ts?: number };
      if (!data || (!data.dataUrl && !data.url)) return;
      if (data.ts && processedTs.has(data.ts)) return; // 같은 이미지 중복 전송 무시
      if (data.ts) processedTs.add(data.ts);
      try {
        const res = await fetch(data.dataUrl || data.url!);
        const blob = await res.blob();
        const file = new File([blob], data.name || 'image.jpg', { type: blob.type || 'image/jpeg' });
        const url = URL.createObjectURL(file);
        blobUrlsRef.current.add(url);
        // 새로 담은 이미지로 자동 이동 (차례로 보기)
        setFiles(prev => { setCurrentIndex(prev.length); return [...prev, { id: Math.random().toString(36).substr(2, 9), url, name: file.name, size: file.size }]; });
      } catch { if (data.ts) processedTs.delete(data.ts); }
    };
    window.addEventListener('message', onExtMessage);

    // 준비 신호 전송 → content script(새 탭) / panel.js(iframe)가 이를 받고 이미지 전송
    const sendReady = () => {
      if (window.parent !== window) window.parent.postMessage({ type: 'SILVIEW_READY' }, '*'); // iframe → 패널
      if (fromExt) window.postMessage({ type: 'SILVIEW_READY' }, '*');                          // 새 탭 → content script
    };
    sendReady();
    const t1 = setTimeout(sendReady, 400);
    const t2 = setTimeout(sendReady, 1200);

    return () => {
      window.removeEventListener('message', onExtMessage);
      clearTimeout(t1); clearTimeout(t2);
    };
  }, []);

  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth < 768);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // 저장된 폴더가 현재도 읽기 가능하면 메뉴에 연결 상태를 표시합니다.
  useEffect(() => {
    if (desktop) return;
    readFolderHandles().then(async (handles) => {
      for (const handle of [...handles].reverse()) {
        if (await hasReadPermission(handle)) {
          setLinkedFolderName(handle.name || '연결된 폴더');
          break;
        }
      }
    });
  }, []);

  useEffect(() => {
    document.title = desktop ? '초뷰 - Windows 이미지 뷰어' : '초뷰 - 광고 없는 간편 편집 기능 이미지 뷰어';
    if (desktop) return;
    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e);
      setIsInstallable(true);
    };
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    return () => window.removeEventListener('beforeinstallprompt', onBeforeInstall);
  }, []);

  // Fix: attach wheel listener with { passive: false } so preventDefault works in modern browsers
  useEffect(() => {
    const el = containerRef.current;
    if (!el || isEditing || currentIndex === null) return;
    const handler = (e: WheelEvent) => {
      e.preventDefault();
      setZoom(prev => Math.min(Math.max(0.1, prev + (e.deltaY > 0 ? -0.05 : 0.05)), 10));
    };
    el.addEventListener('wheel', handler, { passive: false });
    return () => el.removeEventListener('wheel', handler);
  }, [isEditing, currentIndex]);

  const installPWA = async () => {
    const isInIframe = window.self !== window.top;
    if (!deferredPrompt) {
      if (isInIframe) { window.open(window.location.href, '_blank'); return; }
      alert('브라우저가 아직 설치 준비를 마치지 못했습니다.\n브라우저 주소창 우측의 [설치] 아이콘을 직접 눌러보세요.');
      return;
    }
    try {
      deferredPrompt.prompt();
      const { outcome } = await deferredPrompt.userChoice;
      if (outcome === 'accepted') {
        setIsInstallable(false);
        setDeferredPrompt(null);
        setShowInstallInfo(false);
      }
    } catch {
      alert('설치 중 오류가 발생했습니다. 브라우저 주소창의 아이콘을 이용해 주세요.');
    }
  };

  useEffect(() => {
    if (files.length > 0 && currentIndex === null) {
      setCurrentIndex(0);
    }
  }, [files.length, currentIndex]);

  const loadImageFiles = useCallback(async (
    inputFiles: File[],
    options: { focusName?: string; replaceExisting?: boolean } = {},
  ) => {
    const filesArray = inputFiles
      .filter(isImageFile)
      .sort((a, b) => {
        const result = a.name.localeCompare(b.name, 'ko', { numeric: true, sensitivity: 'base' });
        return sortOrder === 'asc' ? result : -result;
      });
    if (!filesArray.length) return;

    const newFiles: ViewerFile[] = await Promise.all(
      filesArray.map(f => {
        return new Promise<ViewerFile>((resolve) => {
          const reader = new FileReader();
          reader.onload = (e) => resolve({
            id: Math.random().toString(36).substr(2, 9),
            url: e.target?.result as string,
            name: f.name,
            size: f.size
          });
          reader.readAsDataURL(f);
        });
      })
    );

    setFiles(prev => {
      const replaceExisting = options.replaceExisting === true;
      const offset = replaceExisting ? 0 : prev.length;
      const focusedBatchIndex = options.focusName
        ? newFiles.findIndex(file => file.name === options.focusName)
        : -1;
      const targetIndex = focusedBatchIndex >= 0 ? offset + focusedBatchIndex : offset;
      setCurrentIndex(targetIndex);
      return replaceExisting ? newFiles : [...prev, ...newFiles];
    });
    resetViewer();
    setShowFileMenu(false);
  }, [sortOrder]);

  const changeSortOrder = useCallback((order: 'asc' | 'desc') => {
    const activeId = currentIndex === null ? null : files[currentIndex]?.id;
    setSortOrder(order);
    setFiles(prev => {
      const sorted = [...prev].sort((a, b) => {
        const result = a.name.localeCompare(b.name, 'ko', { numeric: true, sensitivity: 'base' });
        return order === 'asc' ? result : -result;
      });
      if (activeId) {
        const nextIndex = sorted.findIndex(file => file.id === activeId);
        if (nextIndex >= 0) setCurrentIndex(nextIndex);
      }
      return sorted;
    });
  }, [currentIndex, files]);

  const handleFiles = useCallback(async (selectedFiles: FileList | null) => {
    if (!selectedFiles) return;
    if (desktop) {
      await desktop.openFiles(Array.from(selectedFiles));
      return;
    }
    await loadImageFiles(Array.from(selectedFiles));
  }, [desktop, loadImageFiles]);

  const restoreLaunchedFolder = useCallback(async (directory: any, launchedHandle: any) => {
    if (!await containsLaunchedFile(directory, launchedHandle)) return false;
    const entries = await collectDirectoryImages(directory);
    for (const entry of entries) {
      try {
        if (await entry.handle.isSameEntry(launchedHandle)) {
          await loadImageFiles(entries.map(item => item.file), {
            focusName: entry.file.name,
            replaceExisting: true,
          });
          setLinkedFolderName(directory.name || '연결된 폴더');
          setFolderResumeIssue(null);
          return true;
        }
      } catch { /* 읽을 수 없는 항목은 건너뜁니다. */ }
    }
    return false;
  }, [loadImageFiles]);

  const reconnectSavedFolder = useCallback(async () => {
    const savedDirectories = await readFolderHandles();
    let directory: any = null;
    for (const savedDirectory of [...savedDirectories].reverse()) {
      if (!await hasReadPermission(savedDirectory)) {
        directory = savedDirectory;
        break;
      }
    }
    const launchedHandle = launchedFileHandleRef.current;
    if (!directory || !launchedHandle) {
      setFolderResumeIssue('select-folder');
      return;
    }
    try {
      const permission = typeof directory.requestPermission === 'function'
        ? await directory.requestPermission({ mode: 'read' })
        : 'granted';
      if (permission !== 'granted') return;
      if (await restoreLaunchedFolder(directory, launchedHandle)) return;
      setFolderResumeIssue('select-folder');
    } catch {
      setFolderResumeIssue('select-folder');
    }
  }, [restoreLaunchedFolder]);

  const connectLaunchedFolder = useCallback(async () => {
    const picker = (window as typeof window & {
      showDirectoryPicker?: (options?: { mode?: 'read' | 'readwrite' }) => Promise<any>;
    }).showDirectoryPicker;
    if (!picker) {
      folderInputRef.current?.click();
      return;
    }
    try {
      const directory = await picker.call(window, { mode: 'read' });
      const launchedHandle = launchedFileHandleRef.current;
      if (!launchedHandle || !await restoreLaunchedFolder(directory, launchedHandle)) {
        setFolderResumeIssue('wrong-folder');
        return;
      }
      await saveFolderHandle(directory);
    } catch (error) {
      if ((error as DOMException)?.name !== 'AbortError') {
        console.error('탐색기에서 연 파일의 폴더를 연결하지 못했습니다.', error);
      }
    }
  }, [restoreLaunchedFolder]);

  const handleFolderInput = useCallback(async (selectedFiles: FileList | null) => {
    if (!selectedFiles) return;
    const selected = Array.from(selectedFiles);
    const launchedHandle = folderResumeIssue ? launchedFileHandleRef.current : null;
    if (!launchedHandle) {
      await loadImageFiles(selected);
      return;
    }
    try {
      const launchedFile: File = await launchedHandle.getFile();
      const matchingFile = selected.find(file => file.name === launchedFile.name
        && file.size === launchedFile.size && file.lastModified === launchedFile.lastModified);
      if (matchingFile) {
        await loadImageFiles(selected, { focusName: matchingFile.name, replaceExisting: true });
        setFolderResumeIssue(null);
      } else {
        setFolderResumeIssue('wrong-folder');
      }
    } catch { /* 선택한 폴더가 다른 경우 현재 이미지를 유지합니다. */ }
  }, [folderResumeIssue, loadImageFiles]);

  const openImages = useCallback(() => {
    setShowFileMenu(false);
    if (desktop) void desktop.openImages();
    else fileInputRef.current?.click();
  }, [desktop]);

  const openFolder = useCallback(async () => {
    if (desktop) {
      setShowFileMenu(false);
      await desktop.openFolder();
      return;
    }
    const picker = (window as typeof window & {
      showDirectoryPicker?: (options?: { mode?: 'read' | 'readwrite' }) => Promise<any>;
    }).showDirectoryPicker;

    if (!picker) {
      // 폴더 API를 지원하지 않는 브라우저는 폴더 입력으로 엽니다.
      folderInputRef.current?.click();
      return;
    }

    try {
      // 업로드가 아닌 읽기 전용 접근을 사용해 Chrome의 대량 업로드 확인창을 피합니다.
      const directory = await picker.call(window, { mode: 'read' });
      if (folderResumeIssue && launchedFileHandleRef.current) {
        if (await restoreLaunchedFolder(directory, launchedFileHandleRef.current)) {
          await saveFolderHandle(directory);
        } else {
          setFolderResumeIssue('wrong-folder');
        }
        return;
      }
      await saveFolderHandle(directory);
      setLinkedFolderName(directory.name || '연결된 폴더');
      const entries = await collectDirectoryImages(directory);
      await loadImageFiles(entries.map(entry => entry.file));
    } catch (error) {
      if ((error as DOMException)?.name !== 'AbortError') {
        console.error('폴더를 불러오지 못했습니다.', error);
      }
    }
  }, [desktop, folderResumeIssue, loadImageFiles, restoreLaunchedFolder]);

  // File Handler API — 기본 이미지 앱으로 연 파일도 연결된 폴더에서 이어봅니다.
  useEffect(() => {
    if (desktop) return;
    if (!('launchQueue' in window)) return;
    (window as any).launchQueue.setConsumer(async (launchParams: any) => {
      const fileHandles = launchParams.files as any[] | undefined;
      if (!fileHandles?.length) return;

      const firstHandle = fileHandles[0];
      launchedFileHandleRef.current = firstHandle;
      const savedDirectories = await readFolderHandles();

      // 이전에 연결한 폴더들을 최근 순서로 확인합니다.
      let needsPermission = false;
      for (const savedDirectory of [...savedDirectories].reverse()) {
        if (!await hasReadPermission(savedDirectory)) {
          needsPermission = true;
          continue;
        }
        try {
          if (await restoreLaunchedFolder(savedDirectory, firstHandle)) {
            window.focus();
            return;
          }
        } catch { /* 저장된 폴더가 삭제되었거나 접근 권한이 없으면 단일 파일로 엽니다. */ }
      }

      // 폴더를 연결하지 않았거나 권한 확인이 필요한 경우의 기존 호환 경로입니다.
      const newFiles: File[] = [];
      for (const fileHandle of fileHandles) {
        try {
          const file: File = await fileHandle.getFile();
          if (isImageFile(file)) newFiles.push(file);
        } catch { /* 접근 불가 파일 무시 */ }
      }
      if (!newFiles.length) return;
      await loadImageFiles(newFiles);
      setFolderResumeIssue(needsPermission ? 'permission' : 'select-folder');
      window.focus();
    });
  }, [desktop, loadImageFiles, restoreLaunchedFolder]);

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    handleFiles(e.dataTransfer.files);
  };

  const resetViewer = (preserveZoom = false) => {
    if (!preserveZoom) setZoom(DEFAULT_VIEWER_ZOOM);
    setRotation(0); setFlip(false); setPosition({ x: 0, y: 0 }); setIsEditing(false);
  };

  useEffect(() => {
    if (!desktop) return;
    const applyLibrary = (library: DesktopLibrary) => {
      if (library.revision <= desktopRevisionRef.current) return;
      desktopRevisionRef.current = library.revision;
      const sorted = [...library.files].sort((a, b) => {
        const result = a.name.localeCompare(b.name, 'ko', { numeric: true, sensitivity: 'base' });
        return sortOrder === 'asc' ? result : -result;
      });
      const selectedIndex = sorted.findIndex(file => file.id === library.selectedId);
      setFiles(sorted);
      setCurrentIndex(sorted.length ? Math.max(0, selectedIndex) : null);
      setLinkedFolderName(library.folderName);
      setDesktopVersion(library.version);
      setFolderResumeIssue(null);
      setDesktopError(null);
      setShowFileMenu(false);
      resetViewer(true);
    };
    const unsubscribeLibrary = desktop.onLibrary(applyLibrary);
    const unsubscribeError = desktop.onError(setDesktopError);
    desktop.getLibrary().then(applyLibrary).catch(() => setDesktopError('설치형 앱에 연결하지 못했습니다. 초뷰를 다시 실행해 주세요.'));
    return () => { unsubscribeLibrary(); unsubscribeError(); };
  }, [desktop, sortOrder]);

  const moveImage = useCallback((direction: -1 | 1) => {
    if (files.length <= 1) return;
    setCurrentIndex(prev => {
      if (prev === null) return 0;
      return (prev + direction + files.length) % files.length;
    });
    // 다음/이전 이미지에서도 사용자가 조정한 배율은 유지합니다.
    resetViewer(true);
  }, [files.length]);

  const nextImage = useCallback(() => moveImage(1), [moveImage]);
  const prevImage = useCallback(() => moveImage(-1), [moveImage]);

  const removeFile = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const idx = files.findIndex(f => f.id === id);
    const fileToRemove = files[idx];
    setFiles(prev => prev.filter(f => f.id !== id));
    if (files.length === 1) {
      setCurrentIndex(null);
    } else if (currentIndex === idx) {
      setCurrentIndex(prev => (prev !== null && prev >= files.length - 1) ? Math.max(0, files.length - 2) : prev);
    } else if (currentIndex !== null && idx < currentIndex) {
      setCurrentIndex(prev => (prev ?? 0) - 1);
    }
  };

  // 담긴 이미지 전체를 순차 다운로드
  const downloadImage = async (url: string, name: string) => {
    if (desktop) {
      await desktop.saveImage(url, name);
      return;
    }
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
  };

  const downloadAll = async () => {
    if (files.length === 0) return;
    setShowFileMenu(false);
    if (desktop) {
      await desktop.saveAll(files.map(file => ({ url: file.url, name: file.name })));
      return;
    }
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      const a = document.createElement('a');
      a.href = f.url;
      a.download = f.name || `image_${i + 1}.jpg`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      await new Promise(r => setTimeout(r, 350)); // 브라우저 연속 다운로드 처리 간격
    }
  };

  const updateBlurRegions = useCallback(() => {
    if (!fabricCanvasRef.current) return;
    const canvas = fabricCanvasRef.current;

    // 기존 블러 패치 제거
    canvas.getObjects()
      .filter(o => (o as any).name === 'blurPatch')
      .forEach(o => canvas.remove(o));

    const blurRects = canvas.getObjects().filter(o => (o as any).name === 'blurControl');
    if (blurRects.length === 0) { canvas.requestRenderAll(); return; }

    const baseImg = canvas.getObjects().find(o => (o as any).name === 'baseImage') as fabric.Image | undefined;
    if (!baseImg) return;

    const imgEl = (baseImg as any)._element as HTMLImageElement;
    if (!imgEl) return;

    const scaleX = baseImg.scaleX || 1;
    const scaleY = baseImg.scaleY || 1;
    const iW = (baseImg.width || 0) * scaleX;
    const iH = (baseImg.height || 0) * scaleY;
    const iLeft = baseImg.left || 0;
    const iTop  = baseImg.top  || 0;

    blurRects.forEach(blurRect => {
      const b = blurRect.getBoundingRect();
      const rl = b.left, rt = b.top, rw = b.width, rh = b.height;

      // 패딩 추가로 블러 경계 번짐 방지
      const pad = 28;
      const srcX = Math.max(0, rl - iLeft - pad);
      const srcY = Math.max(0, rt - iTop  - pad);
      const srcW = Math.min(iW - srcX, rw + pad * 2);
      const srcH = Math.min(iH - srcY, rh + pad * 2);

      // 픽셀화(모자이크): 작게 축소 후 nearest-neighbor로 확대
      const BLOCK = 5; // 모자이크 블록 크기 (px)

      // 소스 좌표 범위 클램핑 (흰 박스 방지)
      const natW = imgEl.naturalWidth  || imgEl.width;
      const natH = imgEl.naturalHeight || imgEl.height;
      const sx = Math.max(0, Math.min(srcX / scaleX, natW - 1));
      const sy = Math.max(0, Math.min(srcY / scaleY, natH - 1));
      const sw = Math.min(srcW / scaleX, natW - sx);
      const sh = Math.min(srcH / scaleY, natH - sy);

      const smallW = Math.max(1, Math.round(srcW / BLOCK));
      const smallH = Math.max(1, Math.round(srcH / BLOCK));

      // 1단계: 원본 영역을 작은 캔버스에 그림
      const tmp = document.createElement('canvas');
      tmp.width = smallW; tmp.height = smallH;
      tmp.getContext('2d')!.drawImage(imgEl, sx, sy, sw, sh, 0, 0, smallW, smallH);

      // 2단계: 스무딩 OFF로 확대 → 픽셀화
      const off = document.createElement('canvas');
      off.width  = Math.ceil(srcW);
      off.height = Math.ceil(srcH);
      const ctx = off.getContext('2d')!;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(tmp, 0, 0, smallW, smallH, 0, 0, srcW, srcH);

      // 실제 rect 크기로 크롭
      const crop = document.createElement('canvas');
      crop.width  = Math.ceil(rw);
      crop.height = Math.ceil(rh);
      crop.getContext('2d')!.drawImage(off,
        rl - iLeft - srcX, rt - iTop - srcY, rw, rh,
        0, 0, rw, rh);

      // Use the canvas directly so an older drag position cannot finish loading later.
      const patch = new fabric.FabricImage(crop, {
        left: rl, top: rt, originX: 'left', originY: 'top',
        selectable: false, evented: false, excludeFromExport: true,
      });
      (patch as any).name = 'blurPatch';
      canvas.insertAt(canvas.getObjects().indexOf(baseImg) + 1, patch);
    });

    canvas.requestRenderAll();
  }, []);

  const snapshot = useCallback(() => {
    const canvas = fabricCanvasRef.current;
    if (!canvas || restoringRef.current) return;
    const state = canvas.toObject(['name', 'selectable', 'evented', 'arrowShape', 'dialogueHeight',
      'cornerSize', 'cornerColor', 'cornerStrokeColor', 'borderColor', 'transparentCorners']);
    // Fabric temporarily sets selectable=false while the text input is active.
    for (const item of state.objects) {
      if (item.type === 'IText' || item.type === 'Textbox') item.selectable = true;
    }
    return JSON.stringify(state);
  }, []);

  const saveHistory = useCallback((json = snapshot()) => {
    if (!json) return;
    setUndoHistory(prev => {
      if (prev[prev.length - 1] === json) return prev;
      const next = [...prev, json];
      return next.length > 20 ? next.slice(1) : next;
    });
  }, [snapshot]);

  const undoEdit = useCallback(async () => {
    const canvas = fabricCanvasRef.current;
    const history = undoHistoryRef.current;
    if (!canvas || !history.length || restoringRef.current || regionCleanupRef.current) return;
    restoringRef.current = true;
    try {
      canvas.discardActiveObject();
      await canvas.loadFromJSON(history[history.length - 1]);
      if (fabricCanvasRef.current !== canvas) return;
      setSelectedObject(null);
      setUndoHistory(prev => prev.slice(0, -1));
      updateBlurRegions();
      canvas.requestRenderAll();
    } finally {
      restoringRef.current = false;
    }
  }, [updateBlurRegions]);

  const applyEditorZoom = (value: number) => {
    if (!fabricCanvasRef.current) return;
    const canvas = fabricCanvasRef.current;
    canvas.zoomToPoint(new fabric.Point(canvas.width! / 2, canvas.height! / 2), value);
    setEditorZoom(value);
    canvas.requestRenderAll();
  };

  const zoomToFit = () => {
    if (!fabricCanvasRef.current) return;
    const canvas = fabricCanvasRef.current;
    const baseImg = canvas.getObjects().find(o => (o as any).name === 'baseImage') as fabric.Image;
    if (!baseImg) return;
    const fitZoom = Math.min((canvas.width! - 100) / baseImg.width!, (canvas.height! - 160) / baseImg.height!) * 0.85;
    applyEditorZoom(fitZoom);
  };

  const adjustZoom = (delta: number) => {
    if (!fabricCanvasRef.current) return;
    const canvas = fabricCanvasRef.current;
    const newZoom = Math.min(Math.max(0.1, canvas.getZoom() + delta), 10);
    canvas.zoomToPoint(new fabric.Point(canvas.width! / 2, canvas.height! / 2), newZoom);
    setEditorZoom(newZoom);
  };

  const deleteSelectedObject = useCallback(() => {
    if (!fabricCanvasRef.current) return;
    const canvas = fabricCanvasRef.current;
    const activeObjects = canvas.getActiveObjects();
    if (!activeObjects.length) return;
    saveHistory();
    activeObjects.forEach(obj => { if ((obj as any).name !== 'baseImage' && (obj as any).name !== 'blurredImage') canvas.remove(obj); });
    canvas.discardActiveObject();
    canvas.requestRenderAll();
    setSelectedObject(null);
    updateBlurRegions();
  }, [saveHistory, updateBlurRegions]);

  const cancelRegion = useCallback(() => {
    regionCleanupRef.current?.();
    regionCleanupRef.current = null;
    setRegionTool(null);
  }, []);

  const startRegion = (tool: RegionTool) => {
    const canvas = fabricCanvasRef.current;
    if (!canvas) return;
    cancelRegion();
    if (regionTool === tool) return;
    const cleanup = drawRegion(canvas, tool, region => {
      cancelRegion();
      if (tool === 'crop') {
        applyCaptureCrop(region);
        return;
      }
      // The temporary rectangle stays out of the pre-edit snapshot.
      saveHistory();
      region.set({
        name: 'whiteCover', selectable: true, evented: true, excludeFromExport: false,
        cornerSize: 10, cornerColor: '#2563eb', cornerStrokeColor: '#fff',
        borderColor: '#2563eb', transparentCorners: false,
      });
      region.setCoords();
      canvas.setActiveObject(region);
      canvas.requestRenderAll();
    });
    if (cleanup) {
      regionCleanupRef.current = cleanup;
      setRegionTool(tool);
    }
  };

  const applyCaptureCrop = (selector: fabric.Rect) => {
    const canvas = fabricCanvasRef.current;
    if (!canvas) return;

    const { left = 0, top = 0, width = 0, height = 0, scaleX = 1, scaleY = 1 } = selector;
    const w = width * scaleX, h = height * scaleY;
    const x = left, y = top;
    if (w < 5 || h < 5) { alert('영역이 너무 작습니다.'); return; }

    selector.set('visible', false);
    canvas.renderAll();
    saveHistory();

    // ── 고해상도 크롭: 캔버스를 원본 픽셀 밀도로 임시 확장 후 1:1 캡처 ──
    const baseImg = canvas.getObjects().find(o => (o as any).name === 'baseImage') as fabric.Image;
    const imgEl = baseImg ? (baseImg as any)._element as HTMLImageElement : null;
    const naturalW = imgEl?.naturalWidth ?? (baseImg?.width ?? 1) * (baseImg?.scaleX ?? 1);
    const imgWorldW = (baseImg?.width ?? 1) * (baseImg?.scaleX ?? 1);
    // 픽셀 밀도: 월드 단위 1당 원본 픽셀 수
    const rawDensity = naturalW / imgWorldW;
    // 메모리 한계 방지: 최대 8192px
    const density = Math.min(rawDensity, 8192 / Math.max(w, h));
    const exportW = Math.round(w * density);
    const exportH = Math.round(h * density);

    const origW = canvas.width!;
    const origH = canvas.height!;

    // 캔버스를 크롭 출력 크기로 임시 변경, 뷰포트를 해당 영역에 맞춤
    canvas.setWidth(exportW);
    canvas.setHeight(exportH);
    canvas.setViewportTransform([density, 0, 0, density, -x * density, -y * density]);
    canvas.renderAll();

    const dataUrl = canvas.toDataURL({ format: 'png', quality: 1 });

    // 캔버스 원상복구 — 뷰포트는 반드시 identity로 리셋해야
    // 새 이미지 로드 후 centerObject + zoomToPoint가 올바르게 동작함
    canvas.setWidth(origW);
    canvas.setHeight(origH);
    canvas.setViewportTransform([1, 0, 0, 1, 0, 0]);
    canvas.remove(selector);
    canvas.clear();

    // 다운로드 즉시 실행 (캔버스 복구 전 dataUrl 사용)
    const fileName = currentIndex !== null ? files[currentIndex].name : 'crop.png';
    void downloadImage(dataUrl, fileName.replace(/\.[^.]+$/, '') + '_crop.png');

    fabric.Image.fromURL(dataUrl).then(fImg => {
      fImg.selectable = false;
      fImg.evented = false;
      fImg.shadow = new fabric.Shadow({ color: 'rgba(0,0,0,0.4)', blur: 20 });
      (fImg as any).name = 'baseImage';
      canvas.add(fImg);
      canvas.centerObject(fImg);
      const fitZoom = Math.min((canvas.width! - 100) / fImg.width!, (canvas.height! - 160) / fImg.height!) * 0.85;
      canvas.zoomToPoint(new fabric.Point(canvas.width! / 2, canvas.height! / 2), fitZoom);
      setEditorZoom(fitZoom);
      canvas.renderAll();
      setResizeWidth(exportW);
      setResizeHeight(exportH);
    });
  };

  // Fix: properly manage keydown cleanup via ref so listener is removed when editor closes
  useEffect(() => {
    if (!isEditing || !canvasRef.current || currentIndex === null) return;
    setUndoHistory([]);
    setSelectedObject(null);
    setRegionTool(null);
    undoHistoryRef.current = [];

    const img = new Image();
    img.src = files[currentIndex].url;
    img.onload = () => {
      if (!canvasRef.current) return;
      const MAX = 4096;
      let iW = img.width, iH = img.height;
      if (iW > MAX || iH > MAX) {
        const r = iW / iH;
        if (iW > iH) { iW = MAX; iH = iW / r; } else { iH = MAX; iW = iH * r; }
      }
      setResizeWidth(Math.round(img.width));
      setResizeHeight(Math.round(img.height));

      const editorEl = canvasRef.current.parentElement;
      const cW = editorEl?.clientWidth || 900;
      const cH = editorEl?.clientHeight || 600;
      const initialZoom = Math.min((cW - 100) / iW, (cH - 160) / iH) * 0.85;
      setEditorZoom(initialZoom);

      const canvas = new fabric.Canvas(canvasRef.current!, {
        width: cW, height: cH,
        backgroundColor: '#1a1a2e',
        preserveObjectStacking: true,
        defaultCursor: 'grab',
      });
      fabricCanvasRef.current = canvas;

      fabric.Image.fromURL(files[currentIndex].url).then(fImg => {
        if (fabricCanvasRef.current !== canvas) return;
        fImg.scaleToWidth(iW);
        fImg.selectable = false;
        fImg.evented = false;
        fImg.shadow = new fabric.Shadow({ color: 'rgba(0,0,0,0.5)', blur: 24 });
        (fImg as any).name = 'baseImage';
        canvas.add(fImg);
        canvas.centerObject(fImg);
        canvas.zoomToPoint(new fabric.Point(cW / 2, cH / 2), initialZoom);
        
        canvas.renderAll();
      });

      const showBlurBorder = (obj: fabric.Object) => {
        const z = canvas.getZoom();
        // fill 투명 + 점선 테두리만 표시 (블러 효과가 아래로 비침)
        obj.set({ fill: 'transparent', stroke: '#3b82f6', strokeWidth: 2 / z, strokeDashArray: [8 / z, 4 / z], opacity: 0.5 });
        canvas.requestRenderAll();
      };
      const hideBlurBorders = () => {
        canvas.getObjects()
          .filter(o => (o as any).name === 'blurControl')
          .forEach(o => o.set({ stroke: 'transparent', strokeWidth: 0, opacity: 0 }));
        canvas.requestRenderAll();
      };

      canvas.on('selection:created', e => {
        const obj = e.selected?.[0];
        setSelectedObject(obj || null);
        if ((obj as any)?.name === 'blurControl') showBlurBorder(obj!);
      });
      canvas.on('selection:updated', e => {
        const obj = e.selected?.[0];
        setSelectedObject(obj || null);
        if ((obj as any)?.name === 'blurControl') showBlurBorder(obj!);
      });
      canvas.on('selection:cleared', () => { setSelectedObject(null); hideBlurBorders(); });
      canvas.on('object:moving', (e) => { if ((e.target as any)?.name === 'blurControl') updateBlurRegions(); });
      canvas.on('object:scaling', (e) => { if ((e.target as any)?.name === 'blurControl') updateBlurRegions(); });
      canvas.on('object:rotating', (e) => { if ((e.target as any)?.name === 'blurControl') updateBlurRegions(); });
      let beforeEdit: string | undefined;
      const rememberBeforeEdit = () => { beforeEdit = snapshot(); };
      canvas.on('before:transform', rememberBeforeEdit);
      canvas.on('text:editing:entered', rememberBeforeEdit);
      canvas.on('text:changed', ({ target }) => fitDialogue(target));
      canvas.on('object:modified', () => {
        if (beforeEdit) saveHistory(beforeEdit);
        beforeEdit = undefined;
        updateBlurRegions();
      });

      canvas.on('mouse:wheel', opt => {
        const delta = opt.e.deltaY;
        let z = canvas.getZoom() * (0.999 ** delta);
        z = Math.min(20, Math.max(0.01, z));
        canvas.zoomToPoint(new fabric.Point(opt.e.offsetX, opt.e.offsetY), z);
        setEditorZoom(z);
        opt.e.preventDefault();
        opt.e.stopPropagation();
      });

      let isPanning = false, lastX = 0, lastY = 0;
      let initDist = 0, initZoom = canvas.getZoom();

      canvas.on('mouse:down', opt => {
        const e = opt.e as any;
        const isBg = !opt.target || (opt.target as any).name === 'baseImage';
        const isTouch1 = e.touches && e.touches.length === 1;
        const isTouch2 = e.touches && e.touches.length === 2;
        const isLeftMouse = !e.touches && (e.button === 0 || e.button === undefined);

        if (regionCleanupRef.current) return;
        // 빈 배경/이미지를 그냥 드래그하면 손모양으로 이동 (객체 위는 객체 이동)
        if ((isTouch1 && isBg) || isTouch2 || (isLeftMouse && isBg) || e.altKey || e.button === 1) {
          isPanning = true;
          canvas.selection = false;
          canvas.defaultCursor = 'grabbing';
          canvas.setCursor('grabbing');
          if (isTouch2) {
            lastX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
            lastY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
            initDist = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
            initZoom = canvas.getZoom();
          } else if (isTouch1) {
            lastX = e.touches[0].clientX;
            lastY = e.touches[0].clientY;
          } else {
            lastX = e.clientX;
            lastY = e.clientY;
          }
        }
      });
      
      canvas.on('mouse:move', opt => {
        if (!isPanning) return;
        const e = opt.e as any;
        const isTouch1 = e.touches && e.touches.length === 1;
        const isTouch2 = e.touches && e.touches.length === 2;
        let cX = 0, cY = 0;

        if (isTouch2) {
          cX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
          cY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
          if (initDist > 0) {
            const dist = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
            let z = initZoom * (dist / initDist);
            z = Math.min(20, Math.max(0.01, z));
            canvas.zoomToPoint(new fabric.Point(cX, cY), z);
            setEditorZoom(z);
          }
        } else if (isTouch1) {
          cX = e.touches[0].clientX;
          cY = e.touches[0].clientY;
        } else if (!e.touches) {
          cX = e.clientX;
          cY = e.clientY;
        } else {
          return;
        }

        const vpt = canvas.viewportTransform!;
        vpt[4] += cX - lastX;
        vpt[5] += cY - lastY;
        canvas.requestRenderAll();
        lastX = cX;
        lastY = cY;
        if (e.preventDefault) e.preventDefault();
        if (e.stopPropagation) e.stopPropagation();
      });
      
      canvas.on('mouse:up', () => {
        if (isPanning) {
          canvas.setViewportTransform(canvas.viewportTransform!);
          isPanning = false;
          canvas.selection = true;
          canvas.defaultCursor = 'grab';
          canvas.setCursor('grab');
          initDist = 0;
        }
      });

      const handleKeyDown = (e: KeyboardEvent) => {
        if (regionCleanupRef.current) {
          if (e.key === 'Escape') cancelRegion();
          return;
        }
        const active = canvas.getActiveObject();
        if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement
          || (active instanceof fabric.IText && active.isEditing)) return;
        if (e.key === 'Delete' || e.key === 'Backspace') deleteSelectedObject();
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
          e.preventDefault();
          void undoEdit();
        }
      };
      window.addEventListener('keydown', handleKeyDown);
      // Fix: store cleanup so it runs when editor closes, not just on img.onload return
      editorCleanupRef.current = () => window.removeEventListener('keydown', handleKeyDown);
    };

    return () => {
      img.onload = null;
      regionCleanupRef.current?.();
      regionCleanupRef.current = null;
      editorCleanupRef.current?.();
      editorCleanupRef.current = null;
      if (fabricCanvasRef.current) {
        fabricCanvasRef.current.dispose();
        fabricCanvasRef.current = null;
      }
    };
  }, [isEditing, currentIndex, files, saveHistory, snapshot, cancelRegion, deleteSelectedObject, undoEdit, updateBlurRegions]);

  const addShape = (type: 'rect' | 'circle' | 'text' | 'line' | 'arrow' | 'blur') => {
    if (!fabricCanvasRef.current) return;
    const canvas = fabricCanvasRef.current;
    if (regionCleanupRef.current) cancelRegion();
    saveHistory();
    const cover = type === 'text' && isCover(canvas.getActiveObject()) ? canvas.getActiveObject() : null;
    const strokeDashArray = isDashed ? [5, 5] : undefined;

    const z = canvas.getZoom();
    const vpt = canvas.viewportTransform!;
    const cx = (canvas.width!  / 2 - vpt[4]) / z;
    const cy = (canvas.height! / 2 - vpt[5]) / z;

    let obj: fabric.Object | undefined;
    if (type === 'rect')
      obj = new fabric.Rect({ width: 360, height: 240, fill: 'transparent', stroke: brushColor, strokeWidth: 9, strokeDashArray, left: cx - 180, top: cy - 120 });
    else if (type === 'circle')
      obj = new fabric.Circle({ radius: 150, fill: 'transparent', stroke: brushColor, strokeWidth: 9, strokeDashArray, left: cx - 150, top: cy - 150 });
    else if (type === 'line')
      obj = new fabric.Line([0, 0, 450, 0], { stroke: brushColor, strokeWidth: 9, strokeDashArray, strokeLineCap: 'round', left: cx - 225, top: cy });
    else if (type === 'arrow') {
      const sw = 9, th = 52, tb = 30;
      const bEnd = 450 - th;
      obj = new fabric.Path(
        `M 0 ${-sw / 2} L ${bEnd} ${-sw / 2} L ${bEnd} ${-tb} L 450 0 L ${bEnd} ${tb} L ${bEnd} ${sw / 2} L 0 ${sw / 2} Z`,
        { fill: brushColor, stroke: 'transparent', left: cx - 225, top: cy - tb }
      );
      (obj as any).arrowShape = true;
    } else if (type === 'text') {
      if (cover) {
        setBrushColor('#000000');
        obj = createDialogue(cover);
      } else {
        obj = new fabric.IText('텍스트', { fontSize: 84, fill: brushColor, fontFamily: 'Inter, sans-serif', left: cx, top: cy });
      }
    } else if (type === 'blur') {
      const z = canvas.getZoom();
      // fill 투명 + 점선 테두리(선택 시에만), 해제 시 opacity:0
      obj = new fabric.Rect({
        width: 360, height: 240,
        fill: 'transparent',
        stroke: '#3b82f6', strokeWidth: 2 / z, strokeDashArray: [8 / z, 4 / z],
        opacity: 0.5, left: cx - 180, top: cy - 120,
      });
      (obj as any).name = 'blurControl';
    }

    if (obj) {
      const isBlur = (obj as any).name === 'blurControl';
      obj.set({
        cornerSize: isBlur ? 10 : 4,
        cornerColor: '#3b82f6',
        cornerStrokeColor: '#ffffff',
        transparentCorners: false,
        borderColor: isBlur ? '#3b82f6' : '#3b82f6',
        borderScaleFactor: 1.5,
        hasBorders: true,
      });
      canvas.add(obj);
      canvas.setActiveObject(obj);
      if (cover && obj instanceof fabric.IText) {
        obj.enterEditing();
        obj.selectAll();
        canvas.requestRenderAll();
      }
      if (type === 'blur') updateBlurRegions();
    }
  };

  useEffect(() => {
    if (!fabricCanvasRef.current || !selectedObject || (selectedObject as any).name === 'baseImage') return;
    const obj = selectedObject;
    if ((obj as any).name === 'blurControl' || isCover(obj)) return;
    
    const strokeDashArray = isDashed ? [5, 5] : undefined;
    let needsRender = false;
    if ((obj as any).arrowShape) {
      if (obj.fill !== brushColor) { obj.set({ fill: brushColor }); needsRender = true; }
    } else if (['rect', 'circle', 'line', 'path'].includes(obj.type ?? '')) {
      if (obj.stroke !== brushColor || JSON.stringify(obj.strokeDashArray) !== JSON.stringify(strokeDashArray)) {
        obj.set({ stroke: brushColor, strokeDashArray }); needsRender = true;
      }
    } else if (obj instanceof fabric.IText && obj.fill !== brushColor) {
      obj.set({ fill: brushColor }); needsRender = true;
    }
    if (needsRender) fabricCanvasRef.current.renderAll();
  }, [brushColor, isDashed, selectedObject]);

  const handleResizeChange = (side: 'w' | 'h', val: number) => {
    const ratio = resizeWidth / resizeHeight;
    if (side === 'w') {
      setResizeWidth(val);
      if (maintainAspect) setResizeHeight(Math.round(val / ratio));
    } else {
      setResizeHeight(val);
      if (maintainAspect) setResizeWidth(Math.round(val * ratio));
    }
  };

  const saveEditedImage = () => {
    if (!fabricCanvasRef.current || currentIndex === null) return;
    const canvas = fabricCanvasRef.current;
    
    // Hide blur control outlines before export
    const blurRects = canvas.getObjects().filter(o => (o as any).name === 'blurControl');
    blurRects.forEach(r => r.set('visible', false));
    canvas.discardActiveObject();
    canvas.renderAll();

    const baseImg = canvas.getObjects().find(o => (o as any).name === 'baseImage') as fabric.Image;
    if (!baseImg) {
      blurRects.forEach(r => r.set('visible', true));
      return;
    }

    // ── 고해상도 저장: 캔버스를 원본 픽셀 밀도로 임시 확장 후 1:1 캡처 ──
    const imgEl = (baseImg as any)._element as HTMLImageElement;
    const naturalW = imgEl?.naturalWidth ?? baseImg.width!;
    const naturalH = imgEl?.naturalHeight ?? baseImg.height!;
    const imgWorldW = baseImg.width! * (baseImg.scaleX ?? 1);
    const imgWorldH = baseImg.height! * (baseImg.scaleY ?? 1);
    const imgLeft = baseImg.left ?? 0;
    const imgTop  = baseImg.top  ?? 0;

    // 사용자가 지정한 출력 크기 (기본: 원본 해상도, 최대 8192px)
    const aspect = naturalW / naturalH;
    const requestedW = resizeWidth > 0 ? resizeWidth : naturalW;
    // Scale both dimensions together so long webtoon panels keep the bottom, too.
    const targetW = Math.min(requestedW, 8192, 8192 * aspect);
    const outW = Math.max(1, Math.round(targetW));
    const outH = Math.max(1, Math.round(targetW / aspect));

    // 월드 → 출력 픽셀 변환 스케일
    const scale = Math.min(outW / imgWorldW, outH / imgWorldH);

    const origW = canvas.width!;
    const origH = canvas.height!;
    const origVpt = [...canvas.viewportTransform!] as fabric.TMat2D;

    canvas.setWidth(outW);
    canvas.setHeight(outH);
    canvas.setViewportTransform([scale, 0, 0, scale, -imgLeft * scale, -imgTop * scale]);
    canvas.renderAll();

    const dataUrl = canvas.toDataURL({ format: 'png', quality: 1 });

    canvas.setWidth(origW);
    canvas.setHeight(origH);
    canvas.setViewportTransform(origVpt);
    blurRects.forEach(r => r.set('visible', true));
    canvas.renderAll();

    fetch(dataUrl).then(r => r.blob()).then(blob => {
      setFiles(prev => { const n = [...prev]; n[currentIndex] = { ...n[currentIndex], url: dataUrl, size: blob.size }; return n; });
      void downloadImage(dataUrl, `edited_${files[currentIndex].name.replace(/\.[^.]+$/, '')}.png`);
      setIsEditing(false);
    });
  };

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (currentIndex === null || isEditing) return;
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        nextImage();
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        prevImage();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [currentIndex, isEditing, nextImage, prevImage]);

  // ─── Editor toolbar shape buttons config ────────────────────────
  const shapeButtons = [
    { type: 'rect' as const, Icon: Square, label: '사각형' },
    { type: 'circle' as const, Icon: Circle, label: '원형' },
    { type: 'line' as const, Icon: Minus, label: '선' },
    { type: 'arrow' as const, Icon: MoveRight, label: '화살표' },
    { type: 'text' as const, Icon: Type, label: '텍스트' },
    { type: 'blur' as const, Icon: Droplet, label: '블러' },
  ];

  return (
    <div className="relative w-full h-screen flex flex-col font-sans select-none text-[#1F2937]" data-fullscreen={fullscreen || undefined}>

      {/* ── Header ─────────────────────────────────────────────── */}
      <header className="h-12 border-b border-gray-200 bg-white flex items-center px-1.5 sm:px-4 z-50 flex-shrink-0 gap-1 sm:gap-3">
        <div className="flex items-center gap-1 sm:gap-5">
          {/* Logo */}
          <div className="flex items-center gap-1 sm:gap-2 whitespace-nowrap">
            <img src={`${import.meta.env.BASE_URL}silview-96.png`} alt="초뷰" className="w-8 h-8 object-contain" />
            <span className="text-sm font-bold tracking-tight text-gray-900">초뷰</span>
            {desktop && <span className="hidden md:inline text-[10px] text-gray-400">Windows {desktopVersion}</span>}
          </div>

          {/* Nav */}
          <nav className="flex items-center text-xs font-medium text-gray-500">
            <div className="relative">
              <button
                onClick={() => setShowFileMenu(!showFileMenu)}
                className={`px-2 md:px-3 py-1.5 rounded-md transition-colors flex items-center gap-1 ${showFileMenu ? 'bg-gray-100 text-gray-900' : 'hover:bg-gray-100'}`}
              >
                <Settings size={13} className="md:hidden" />
                <span className="hidden md:inline">파일</span>
              </button>
              <AnimatePresence>
                {showFileMenu && (
                  <motion.div
                    initial={{ opacity: 0, y: 4, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 4, scale: 0.97 }}
                    transition={{ duration: 0.1 }}
                    className="absolute top-full left-0 mt-1.5 w-52 bg-white border border-gray-200 shadow-xl rounded-xl py-1.5 z-[60] ring-1 ring-black/5"
                  >
                    {[
                      { isFile: true, Icon: Upload, label: '이미지 열기' },
                      { isFile: false, onClick: openFolder, Icon: FolderOpen, label: desktop ? '폴더 열기' : '폴더 열기·이어보기 연결' },
                    ].map(({ isFile, onClick, Icon, label }) => (
                      isFile ? (
                        <div key={label} className="relative overflow-hidden w-full text-left px-3 py-2 hover:bg-gray-50 flex items-center gap-2.5 transition-colors text-gray-700 cursor-pointer">
                          <Icon size={13} className="text-gray-400 pointer-events-none" /> <span className="pointer-events-none">{label}</span>
                          <button type="button" aria-label="이미지 열기" className="absolute inset-0 w-full h-full cursor-pointer" onClick={openImages} />
                        </div>
                      ) : (
                        <button key={label} onClick={onClick} className="w-full text-left px-3 py-2 hover:bg-gray-50 flex items-center gap-2.5 transition-colors text-gray-700">
                          <Icon size={13} className="text-gray-400" /> {label}
                        </button>
                      )
                    ))}
                    <div className="px-3 pt-1 pb-1.5 text-[10px] leading-relaxed text-gray-400">
                      {desktop ? (
                        <>같은 폴더 자동 이어보기<br />{linkedFolderName || '이미지 하나를 열면 폴더 목록을 불러옵니다.'}</>
                      ) : linkedFolderName ? (
                        <><span className="text-blue-500 font-semibold">이어보기 연결됨</span><br />{linkedFolderName}</>
                      ) : (
                        <>폴더를 한 번 연결하면<br />기본 이미지 열기에서도 이어볼 수 있습니다.</>
                      )}
                    </div>
                    {files.length > 0 && (
                      <>
                        <div className="h-px bg-gray-100 my-1 mx-3" />
                        <button onClick={downloadAll} className="w-full text-left px-3 py-2 hover:bg-gray-50 flex items-center gap-2.5 transition-colors text-gray-700">
                          <Download size={13} className="text-gray-400" /> 전체 다운로드 ({files.length}장)
                        </button>
                      </>
                    )}
                    <div className="h-px bg-gray-100 my-1 mx-3" />
                    <button onClick={() => desktop ? desktop.openDefaultApps() : setShowInstallInfo(true)} className="w-full text-left px-3 py-2 hover:bg-blue-50 flex items-center gap-2.5 transition-colors text-blue-600">
                      <Monitor size={13} /> {desktop ? '기본 이미지 앱 설정' : 'PC 앱으로 설치'}
                    </button>
                    <div className="h-px bg-gray-100 my-1 mx-3" />
                    <button
                      onClick={() => { if (confirm('모든 이미지를 비울까요?')) { setFiles([]); setCurrentIndex(null); setShowFileMenu(false); } }}
                      className="w-full text-left px-3 py-2 hover:bg-red-50 text-red-500 flex items-center gap-2.5 transition-colors"
                    >
                      <Trash2 size={13} /> 모두 비우기
                    </button>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
            <button
              onClick={() => currentIndex !== null && setIsEditing(!isEditing)}
              className={`px-2.5 py-1.5 rounded-md transition-colors flex items-center gap-1.5 font-semibold ${isEditing ? 'bg-blue-50 text-blue-600' : 'hover:bg-gray-100 text-gray-700'}`}
            >
              <Edit3 size={13} />
              <span>{isEditing ? '뷰어' : '편집'}</span>
            </button>
            <button
              onClick={() => setShowGallery(!showGallery)}
              className={`px-2 md:px-3 py-1.5 rounded-md transition-colors flex items-center gap-1 ${showGallery ? 'bg-gray-100 text-gray-900' : 'hover:bg-gray-100'}`}
            >
              <Grid size={12} />
              <span className="hidden md:inline">라이브러리</span>
            </button>
          </nav>
        </div>

        {/* Banner */}
        <div className="flex-1 flex justify-center">
          <a
            href="https://choshg.com/"
            target="_blank"
            rel="noopener noreferrer"
            className="hidden xl:flex items-center gap-1.5 px-4 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition-all hover:scale-[1.03] hover:shadow-md"
            style={{ background: '#0d1266', color: '#ffd700', border: '1px solid rgba(255,215,0,0.4)', boxShadow: '0 2px 12px rgba(13,18,102,0.3)' }}
          >
            어려운 AI를 공무원의 언어로 바꾸는 사람 - 초실행관
            <ExternalLink size={11} style={{ opacity: 0.8 }} />
          </a>
        </div>

        {/* Right controls */}
        <div className="flex items-center sm:gap-1.5 flex-shrink-0 ml-auto">
          {currentIndex !== null && !isEditing && (
            <div className="hidden lg:flex items-center bg-gray-100 rounded-lg px-1 py-1 gap-0.5 mr-1">
              <button onClick={() => setRotation(r => r - 90)} className="p-1.5 hover:bg-white hover:shadow-sm rounded-md text-gray-500 hover:text-gray-800 transition-all" title="반시계 회전"><RotateCcw size={14} /></button>
              <button onClick={() => setRotation(r => r + 90)} className="p-1.5 hover:bg-white hover:shadow-sm rounded-md text-gray-500 hover:text-gray-800 transition-all" title="시계 회전"><RotateCw size={14} /></button>
              <div className="w-px h-3.5 bg-gray-300 mx-0.5" />
              <button onClick={() => setFlip(!flip)} className={`p-1.5 hover:bg-white hover:shadow-sm rounded-md transition-all ${flip ? 'text-blue-600' : 'text-gray-500'}`} title="좌우반전"><FlipHorizontal size={14} /></button>
              <div className="w-px h-3.5 bg-gray-300 mx-0.5" />
              <button onClick={() => setZoom(prev => Math.min(Math.max(0.1, prev - 0.2), 10))} className="p-1.5 hover:bg-white hover:shadow-sm rounded-md text-gray-500 hover:text-gray-800 transition-all" title="축소"><ZoomOut size={14} /></button>
              <span data-testid="viewer-zoom" className="text-[10px] font-mono w-10 text-center text-gray-600 font-bold">{Math.round(zoom * 100)}%</span>
              <button onClick={() => setZoom(prev => Math.min(Math.max(0.1, prev + 0.2), 10))} className="p-1.5 hover:bg-white hover:shadow-sm rounded-md text-gray-500 hover:text-gray-800 transition-all" title="확대"><ZoomIn size={14} /></button>
            </div>
          )}
          {currentIndex !== null && !isEditing && (
            <button type="button" aria-label="전체화면" title="전체화면 (F)" aria-keyshortcuts="F"
              onClick={() => { setShowFileMenu(false); void toggleFullscreen(); }}
              className="flex items-center gap-1 p-2 text-gray-700 hover:bg-gray-100 rounded-lg text-xs font-medium">
              <Maximize size={16} /><span className="hidden lg:inline">전체화면</span>
            </button>
          )}
          <div className="relative overflow-hidden p-2 hover:bg-gray-100 text-gray-400 hover:text-gray-700 rounded-lg transition-colors cursor-pointer" title="이미지 열기">
            <Upload size={16} className="pointer-events-none" />
            <button type="button" aria-label="이미지 열기" className="absolute inset-0 w-full h-full cursor-pointer" onClick={openImages} />
          </div>
          {currentIndex !== null && (
            <button
              onClick={() => { void downloadImage(files[currentIndex].url, files[currentIndex].name); }}
              className="p-2 hover:bg-gray-100 text-gray-400 hover:text-gray-700 rounded-lg transition-colors" title="다운로드"
            >
              <Download size={16} />
            </button>
          )}
          {currentIndex !== null && !isEditing && !isMobile && (
            <button
              onClick={() => {
                if (desktop) { void desktop.printImage(files[currentIndex].url); return; }
                const win = window.open('', '_blank');
                if (!win) return;
                win.document.write(`<!DOCTYPE html><html><head><title>인쇄</title><style>*{margin:0;padding:0;}body{display:flex;align-items:center;justify-content:center;min-height:100vh;background:#fff;}img{max-width:100%;max-height:100vh;object-fit:contain;}@media print{body{margin:0;}img{width:100%;height:auto;}}</style></head><body><img src="${files[currentIndex].url}" onload="window.print();window.close()"/></body></html>`);
                win.document.close();
              }}
              className="p-2 hover:bg-gray-100 text-gray-400 hover:text-gray-700 rounded-lg transition-colors" title="프린트"
            >
              <Printer size={16} />
            </button>
          )}
          {currentIndex !== null && !isEditing && (
            <button
              onClick={(e) => { removeFile(files[currentIndex].id, e); resetViewer(); }}
              className="p-2 hover:bg-red-50 text-gray-400 hover:text-red-500 rounded-lg transition-colors" title="닫기"
            >
              <X size={16} />
            </button>
          )}
          <input ref={fileInputRef} type="file" multiple accept="image/jpeg, image/png, image/webp, image/gif, image/bmp, image/svg+xml" className="sr-only" onChange={e => { handleFiles(e.target.files); e.target.value = ''; }} />
          <input ref={folderInputRef} type="file" multiple accept="image/jpeg, image/png, image/webp, image/gif, image/bmp, image/svg+xml" {...{ webkitdirectory: '' } as React.InputHTMLAttributes<HTMLInputElement>} className="sr-only" onChange={e => { handleFolderInput(e.target.files); e.target.value = ''; }} />
        </div>
      </header>

      {desktopError && (
        <div role="alert" className="flex items-center gap-3 border-b border-red-100 bg-red-50 px-4 py-2 text-xs text-red-800 flex-shrink-0">
          <span className="flex-1">{desktopError}</span>
          <button onClick={() => setDesktopError(null)} title="안내 닫기"><X size={14} /></button>
        </div>
      )}

      {folderResumeIssue && currentIndex !== null && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-blue-100 bg-blue-50 px-4 py-2 text-xs text-blue-950 flex-shrink-0">
          <FolderOpen size={15} className="text-blue-600 flex-shrink-0" />
          <span className="flex-1 min-w-[180px]">
            {folderResumeIssue === 'permission'
              ? '이전에 연결한 폴더의 읽기 권한이 풀려 현재 파일 한 장만 열렸습니다.'
              : folderResumeIssue === 'wrong-folder'
                ? '선택한 폴더에서 현재 이미지를 찾지 못했습니다. 탐색기에서 열었던 이미지가 있는 폴더를 선택해 주세요.'
                : '현재 이미지의 폴더가 연결되어 있지 않아 한 장만 열렸습니다. 해당 폴더를 연결하면 이어볼 수 있습니다.'}
          </span>
          <button
            onClick={folderResumeIssue === 'permission' ? reconnectSavedFolder : connectLaunchedFolder}
            className="rounded-md bg-blue-600 px-2.5 py-1.5 font-semibold text-white hover:bg-blue-700"
          >
            {folderResumeIssue === 'permission' ? '폴더 권한 다시 허용' : '폴더 선택하기'}
          </button>
          {folderResumeIssue === 'permission' && (
            <button onClick={connectLaunchedFolder} className="font-medium text-blue-700 hover:underline">다른 폴더 선택</button>
          )}
        </div>
      )}

      {/* ── Mobile Gallery Strip (상단 고정 행) ──────────────── */}
      <AnimatePresence>
        {showGallery && isMobile && (
          <motion.div
            initial={{ height: 0, opacity: 0 }} animate={{ height: 94, opacity: 1 }} exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.18, ease: 'easeInOut' }}
            className="bg-[#F5F5F7] border-b border-gray-200 flex items-center gap-2 px-3 overflow-x-auto flex-shrink-0"
          >
            <div className="flex flex-col gap-1 flex-shrink-0 border-r border-gray-200 pr-2">
              <button
                onClick={() => changeSortOrder('asc')}
                className={`p-1.5 rounded-md transition-colors ${sortOrder === 'asc' ? 'bg-white text-blue-600 shadow-sm' : 'text-gray-400 hover:bg-gray-200'}`}
                title="파일명 오름차순"
              >
                <ArrowDownAZ size={14} />
              </button>
              <button
                onClick={() => changeSortOrder('desc')}
                className={`p-1.5 rounded-md transition-colors ${sortOrder === 'desc' ? 'bg-white text-blue-600 shadow-sm' : 'text-gray-400 hover:bg-gray-200'}`}
                title="파일명 내림차순"
              >
                <ArrowUpAZ size={14} />
              </button>
            </div>
            {files.length === 0 ? (
              <div className="flex items-center gap-2 text-gray-300">
                <LucideImage size={14} /><span className="text-[10px] whitespace-nowrap">이미지 없음</span>
              </div>
            ) : files.map((file, idx) => (
              <div key={file.id} onClick={() => { setCurrentIndex(idx); resetViewer(true); }}
                className={`flex-shrink-0 w-[68px] h-[68px] rounded-xl overflow-hidden cursor-pointer transition-all ${currentIndex === idx ? 'ring-2 ring-blue-500 ring-offset-2 ring-offset-[#F5F5F7] scale-105' : 'opacity-55 hover:opacity-90'}`}
              >
                <img src={file.url} alt="" className="w-full h-full object-cover" draggable={false} />
              </div>
            ))}
          </motion.div>
        )}
      </AnimatePresence>

      <div className="flex-1 flex overflow-hidden" onClick={() => setShowFileMenu(false)}>

        {/* ── Desktop Gallery Sidebar ──────────────────────────── */}
        <AnimatePresence>
          {showGallery && !isMobile && (
            <motion.aside
              initial={{ width: 0, opacity: 0 }} animate={{ width: 200, opacity: 1 }} exit={{ width: 0, opacity: 0 }}
              transition={{ duration: 0.18, ease: 'easeInOut' }}
              className="border-r border-gray-200 bg-[#F5F5F7] flex flex-col overflow-hidden flex-shrink-0"
            >
              <div className="px-3 py-2.5 border-b border-gray-200 flex items-center justify-between flex-shrink-0">
                <span className="text-[10px] uppercase tracking-widest font-bold text-gray-400">
                  Library <span className="text-gray-300 normal-case font-normal">({files.length})</span>
                </span>
                <div className="flex items-center gap-0.5">
                  <button
                    onClick={() => changeSortOrder('asc')}
                    className={`p-1 rounded-md transition-colors ${sortOrder === 'asc' ? 'bg-white text-blue-600 shadow-sm' : 'text-gray-400 hover:bg-gray-200'}`}
                    title="파일명 오름차순"
                  >
                    <ArrowDownAZ size={12} />
                  </button>
                  <button
                    onClick={() => changeSortOrder('desc')}
                    className={`p-1 rounded-md transition-colors ${sortOrder === 'desc' ? 'bg-white text-blue-600 shadow-sm' : 'text-gray-400 hover:bg-gray-200'}`}
                    title="파일명 내림차순"
                  >
                    <ArrowUpAZ size={12} />
                  </button>
                  <button onClick={openFolder} className="p-1 hover:bg-gray-200 rounded-md text-gray-400 hover:text-gray-600 transition-colors" title="폴더 열기">
                    <FolderOpen size={12} />
                  </button>
                </div>
              </div>
              <div className="flex-1 overflow-y-auto p-2 space-y-0.5">
                {files.length === 0 ? (
                  <div className="flex flex-col items-center justify-center h-32 text-gray-300 gap-2 mt-4">
                    <LucideImage size={22} />
                    <span className="text-[10px]">이미지 없음</span>
                  </div>
                ) : files.map((file, idx) => (
                  <div key={file.id} onClick={() => { setCurrentIndex(idx); resetViewer(true); }}
                    className={`flex items-center gap-2.5 p-2 rounded-lg cursor-pointer group transition-all ${currentIndex === idx ? 'bg-white shadow-sm ring-1 ring-gray-200' : 'hover:bg-gray-200/60'}`}
                  >
                    <div className="w-9 h-9 rounded-md overflow-hidden flex-shrink-0 bg-gray-200">
                      <img src={file.url} alt="" className="w-full h-full object-cover" draggable={false} />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className={`text-[11px] truncate leading-tight ${currentIndex === idx ? 'text-gray-900 font-semibold' : 'text-gray-600 font-medium'}`}>{file.name}</p>
                      <p className="text-[10px] text-gray-400 mt-0.5">{formatSize(file.size)}</p>
                    </div>
                    <button onClick={e => removeFile(file.id, e)} className="p-1 hover:bg-red-100 hover:text-red-500 rounded-md text-gray-300 opacity-0 group-hover:opacity-100 transition-all flex-shrink-0">
                      <X size={11} />
                    </button>
                  </div>
                ))}
              </div>
            </motion.aside>
          )}
        </AnimatePresence>

        {/* ── Main ────────────────────────────────────────────── */}
        <main
          className="flex-1 flex flex-col overflow-hidden"
          onDragOver={e => { e.preventDefault(); setIsDragging(true); }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={onDrop}
        >
          {isEditing ? (
            /* ── Editor ─────────────────────────────────── */
            <div className="flex-1 flex flex-col overflow-hidden">
              {/* Toolbar - 2 Rows for mobile optimization */}
              <div className="bg-white border-b border-gray-100 flex flex-col flex-shrink-0">
                
                {/* Row 1: Shapes + Color */}
                <div className="flex items-center px-1.5 py-1.5 gap-1 w-full overflow-x-auto no-scrollbar">
                  <button type="button" onClick={() => startRegion('cover')} aria-pressed={regionTool === 'cover'}
                    title="대사 위를 드래그해 흰색 사각형으로 가리기"
                    className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-bold border shrink-0 ${regionTool === 'cover' ? 'bg-blue-600 border-blue-600 text-white' : 'bg-blue-50 border-blue-100 text-blue-700 hover:bg-blue-100'}`}>
                    <RectangleHorizontal size={15} fill="white" stroke="#64748b" /> 흰색 가리기
                  </button>
                  <div className="flex items-center bg-gray-50 border border-gray-200 rounded-lg p-0.5 gap-0.5 flex-shrink-0">
                    {shapeButtons.filter(b => b.type !== 'blur').map(({ type, Icon, label }) => (
                      <button key={type} onClick={() => addShape(type)} className={`flex items-center gap-1 px-2 py-1 hover:bg-white hover:shadow-sm rounded-md text-[11px] transition-all font-medium whitespace-nowrap ${type === 'text' && isCover(selectedObject) ? 'bg-blue-100 text-blue-700' : 'text-gray-600 hover:text-gray-900'}`}>
                        <Icon size={12} /> {label}
                      </button>
                    ))}
                  </div>

                  <div className="w-px h-4 bg-gray-200 flex-shrink-0 mx-0.5" />

                  <div className="flex items-center gap-1 flex-shrink-0">
                    <div className="relative w-6 h-6 rounded-md border border-gray-200 overflow-hidden cursor-pointer hover:border-gray-300 transition-colors" title="색상 선택">
                      <input type="color" value={brushColor} onChange={e => setBrushColor(e.target.value)} className="absolute inset-0 w-10 h-10 -m-1 cursor-pointer opacity-0" />
                      <div className="w-full h-full" style={{ backgroundColor: brushColor }} />
                    </div>
                    <button
                      onClick={() => setIsDashed(!isDashed)}
                      className={`px-2 py-1 rounded-md text-[11px] font-medium border transition-all ${isDashed ? 'bg-blue-50 border-blue-200 text-blue-600' : 'border-gray-200 text-gray-500 hover:bg-gray-50'}`}
                    >
                      점선
                    </button>
                  </div>
                </div>

                {/* Row 2: Blur + Tools + Actions */}
                <div className="flex flex-wrap items-center px-1.5 pb-1.5 gap-x-1.5 gap-y-1.5 w-full">
                  
                  {/* Blur (Prominent) */}
                  <button onClick={() => addShape('blur')} className="flex items-center gap-1.5 px-2.5 py-1.5 bg-blue-50 border border-blue-100 text-blue-600 hover:bg-blue-100 hover:border-blue-200 rounded-lg text-[11px] font-bold transition-all shadow-sm flex-shrink-0">
                    <Droplet size={13} fill="currentColor" /> 블러
                  </button>

                  <div className="w-px h-4 bg-gray-200 flex-shrink-0" />

                  {/* Editor zoom */}
                  <div className="flex items-center bg-gray-50 border border-gray-200 rounded-lg p-0.5 flex-shrink-0">
                    <button onClick={() => adjustZoom(-0.1)} className="p-1 hover:bg-white hover:shadow-sm rounded-md text-gray-500 transition-all"><ZoomOut size={12} /></button>
                    <button onClick={zoomToFit} className="px-1.5 py-0.5 text-[10px] font-bold text-blue-600 hover:bg-blue-50 rounded-md min-w-[42px] text-center transition-colors">{Math.round(editorZoom * 100)}%</button>
                    <button onClick={() => adjustZoom(0.1)} className="p-1 hover:bg-white hover:shadow-sm rounded-md text-gray-500 transition-all"><ZoomIn size={12} /></button>
                  </div>

                  <div className="w-px h-4 bg-gray-200 flex-shrink-0" />

                  {/* Undo + Delete */}
                  <button
                    onClick={undoEdit}
                    disabled={undoHistory.length === 0 || !!regionTool}
                    className={`flex items-center gap-1 px-2 py-1.5 rounded-md text-[11px] font-medium transition-all flex-shrink-0 ${undoHistory.length === 0 ? 'text-gray-300 cursor-not-allowed' : 'text-gray-600 hover:bg-gray-100'}`}
                  >
                    <Undo size={12} /> 복구
                  </button>
                  <button onClick={deleteSelectedObject} className="flex items-center gap-1 px-2 py-1.5 rounded-md text-[11px] font-medium text-red-500 hover:bg-red-50 transition-all flex-shrink-0">
                    <Trash2 size={12} /> 삭제
                  </button>

                  <div className="w-px h-4 bg-gray-200 flex-shrink-0" />

                  {/* Crop */}
                  <button
                    onClick={() => startRegion('crop')}
                    aria-pressed={regionTool === 'crop'}
                    className={`flex items-center gap-1 px-2 py-1.5 rounded-md text-[11px] font-medium transition-all flex-shrink-0 ${regionTool === 'crop' ? 'bg-orange-100 text-orange-600 border border-orange-200' : 'text-orange-600 hover:bg-orange-50'}`}
                  >
                    <Crop size={12} /> 자르기
                  </button>

                  <div className="w-px h-4 bg-gray-200 flex-shrink-0" />

                  {/* Resize */}
                  <div className="flex items-center gap-1 text-[9px] font-bold text-gray-400 flex-shrink-0">
                    <span>W</span>
                    <input type="number" value={resizeWidth} onChange={e => handleResizeChange('w', parseInt(e.target.value) || 0)} className="w-12 px-1 py-1 border border-gray-200 rounded-md bg-gray-50 text-gray-700 text-center text-[10px] font-normal" />
                    <span>H</span>
                    <input type="number" value={resizeHeight} onChange={e => handleResizeChange('h', parseInt(e.target.value) || 0)} className="w-12 px-1 py-1 border border-gray-200 rounded-md bg-gray-50 text-gray-700 text-center text-[10px] font-normal" />
                    <button onClick={() => setMaintainAspect(!maintainAspect)} className={`px-1.5 py-1 rounded-md border transition-all font-medium ${maintainAspect ? 'bg-blue-50 border-blue-200 text-blue-600' : 'bg-gray-50 border-gray-200 text-gray-400'}`}>비율</button>
                  </div>

                  {/* Right actions */}
                  <div className="flex items-center gap-1.5 ml-auto flex-shrink-0">
                    {regionTool && (
                      <>
                        <span role="status" className={`text-[11px] font-medium ${regionTool === 'cover' ? 'text-blue-700' : 'text-orange-600'}`}>
                          {regionTool === 'cover' ? '가릴 대사 위를 드래그하세요' : '드래그로 영역 선택 → 자동 적용'}
                        </span>
                        <button onClick={cancelRegion} className="flex items-center gap-1 px-2.5 py-1.5 border border-gray-200 text-gray-600 rounded-lg text-[11px] font-medium hover:bg-gray-50 transition-all">
                          <X size={12} /> 취소
                        </button>
                      </>
                    )}
                    {isCover(selectedObject) && !regionTool && (
                      <button onClick={() => addShape('text')} className="flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 text-blue-700 px-2.5 py-1.5 text-[11px] font-semibold hover:bg-blue-100">
                        <Type size={12} /> 대사 입력
                      </button>
                    )}
                    {!regionTool && (
                      <button onClick={saveEditedImage} className="flex items-center gap-1 px-3 py-1.5 bg-blue-600 text-white rounded-lg text-[11px] font-bold hover:bg-blue-700 shadow-sm shadow-blue-500/20 transition-all">
                        <Save size={12} /> 저장
                      </button>
                    )}
                    <button onClick={() => setIsEditing(false)} className="px-2.5 py-1.5 border border-gray-200 text-gray-600 rounded-lg text-[11px] font-medium hover:bg-gray-50 transition-all">
                      닫기
                    </button>
                  </div>
                </div>
              </div>

              {/* Fabric canvas */}
              <div className="flex-1 relative overflow-hidden bg-[#1a1a2e]">
                <canvas ref={canvasRef} />
              </div>
            </div>

          ) : currentIndex === null ? (
            /* ── Empty State ─────────────────────────────── */
            <div className="flex-1 flex items-center justify-center bg-[#F9FAFB]">
              <div className="text-center space-y-7 max-w-xs px-8">
                <div className="space-y-2">
                  <img src={`${import.meta.env.BASE_URL}silview-192.png`} alt="" className="w-20 h-20 mx-auto" />
                  <h1 className="text-xl font-bold text-slate-900">초뷰</h1>
                  <p className="text-sm text-gray-500 leading-relaxed">사진은 전체화면으로 넘겨 보고,<br />흰색 가리기와 텍스트로 편집하세요.</p>
                </div>
                <div className="flex flex-col gap-2.5">
                  <div className="relative overflow-hidden rounded-xl cursor-pointer transition-all hover:opacity-90" style={{ background: '#0d1266', boxShadow: '0 8px 24px rgba(13,18,102,0.35)' }}>
                    <div className="px-6 py-3 text-sm font-bold text-center pointer-events-none whitespace-nowrap" style={{ color: '#ffd700' }}>
                      이미지 불러오기
                    </div>
                    <button type="button" aria-label="이미지 불러오기" className="absolute inset-0 w-full h-full cursor-pointer" onClick={openImages} />
                  </div>
                  <button onClick={openFolder} className="px-6 py-3 border border-gray-200 text-gray-600 text-sm font-medium rounded-xl hover:bg-gray-50 transition-all whitespace-nowrap">
                    폴더 열기
                  </button>
                </div>
                <div className="grid grid-cols-3 gap-3 pt-1 border-t border-gray-100">
                  {[['광고 없음', Upload], ['이미지 편집', Edit3], [desktop ? 'Windows 설치형' : 'PWA 지원', Monitor]].map(([label, Icon]: any) => (
                    <div key={label} className="text-center py-2">
                      <Icon size={16} className="mx-auto text-gray-300 mb-1.5" />
                      <div className="text-[10px] text-gray-400 font-medium">{label}</div>
                    </div>
                  ))}
                </div>
              </div>
            </div>

          ) : (
            /* ── Image Viewer ────────────────────────────── */
            <div
              ref={containerRef}
              data-testid="viewer-viewport"
              data-idle={idle || undefined}
              className={`flex-1 flex items-center justify-center overflow-hidden touch-none ${fullscreen ? 'fixed inset-0 z-[150]' : 'relative p-4'}`}
              style={{ background: fullscreen ? '#000' : 'radial-gradient(ellipse at 50% 40%, #252535 0%, #15151f 100%)', cursor: idle ? 'none' : 'grab' }}
              onDoubleClick={e => {
                if (!(e.target as Element).closest('button')) void toggleFullscreen();
              }}
              onPointerDown={(e) => {
                showControls();
                (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                (e.currentTarget as any)._panStart = { x: e.clientX, y: e.clientY };
                (e.currentTarget as any)._panning = true;
                (e.currentTarget as HTMLElement).style.cursor = 'grabbing';
              }}
              onPointerMove={(e) => {
                showControls();
                const el = e.currentTarget as any;
                if (!el._panning || !el._panStart) return;
                const dx = e.clientX - el._panStart.x;
                const dy = e.clientY - el._panStart.y;
                el._panStart = { x: e.clientX, y: e.clientY };
                setPosition(prev => ({ x: prev.x + dx, y: prev.y + dy }));
              }}
              onPointerUp={(e) => {
                const el = e.currentTarget as any;
                el._panning = false;
                (e.currentTarget as HTMLElement).style.cursor = 'grab';
              }}
              onPointerLeave={(e) => {
                const el = e.currentTarget as any;
                el._panning = false;
                (e.currentTarget as HTMLElement).style.cursor = 'grab';
              }}
              onTouchStart={(e) => {
                if (e.touches.length === 2) {
                  const dist = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
                  setInitialDistance(dist);
                  setInitialZoom(zoom);
                }
              }}
              onTouchMove={(e) => {
                if (e.touches.length === 2 && initialDistance !== null) {
                  const currentDist = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
                  const scale = currentDist / initialDistance;
                  const newZoom = Math.min(Math.max(0.1, initialZoom * scale), 10);
                  setZoom(newZoom);
                }
              }}
              onTouchEnd={() => {
                setInitialDistance(null);
              }}
            >
              {/* Subtle dot grid */}
              {!fullscreen && <div
                className="absolute inset-0 opacity-[0.06] pointer-events-none"
                style={{ backgroundImage: 'radial-gradient(circle, #fff 1px, transparent 1px)', backgroundSize: '24px 24px' }}
              />}

              {/* 드래그 레이어: 네이티브 포인터 이벤트로 패닝 (Framer drag 제거 — 확대 시 범위 제한 문제 해결) */}
              <div
                key={files[currentIndex].id}
                className="relative flex w-full h-full min-h-0 items-center justify-center"
                style={{ transform: `translate(${position.x}px, ${position.y}px)` }}
              >
                <img
                  data-testid="viewer-image"
                  src={files[currentIndex].url}
                  alt={files[currentIndex].name}
                  className={`max-w-full max-h-full object-contain select-none ${fullscreen ? 'w-full h-full' : ''}`}
                  style={{
                    filter: 'drop-shadow(0 20px 60px rgba(0,0,0,0.6))',
                    transform: `scale(${zoom}) rotate(${rotation}deg) scaleX(${flip ? -1 : 1})`,
                    transition: 'transform 0.18s ease-out',
                    pointerEvents: 'none',
                  }}
                  draggable={false}
                />
              </div>

              {/* Navigation */}
              {fullscreen && (
                <div className="viewer-overlay absolute top-4 inset-x-4 flex justify-between items-center gap-3 text-white z-20"
                  onPointerDown={e => { e.stopPropagation(); showControls(); }} onDoubleClick={e => e.stopPropagation()}>
                  <div className="flex items-center gap-2 rounded-full bg-black/60 px-3 py-2 min-w-0 text-xs">
                    <span className="truncate">{files[currentIndex].name}</span>
                    <span className="whitespace-nowrap text-white/80">{currentIndex + 1} / {files.length}</span>
                  </div>
                  <div className="flex items-center rounded-full bg-black/60 shrink-0">
                    <button type="button" title="화면 맞춤" className="text-xs py-3 px-3 tabular-nums" data-testid="fullscreen-zoom"
                      onClick={() => { setZoom(1); setPosition({ x: 0, y: 0 }); }}>{Math.round(zoom * 100)}%</button>
                    <button type="button" aria-label="전체화면 종료" title="전체화면 종료 (Esc)" className="p-2.5 flex gap-1.5 items-center text-xs rounded-full hover:bg-white/20"
                      onClick={() => void toggleFullscreen()}>
                      <Minimize size={18} /><span className="hidden sm:inline">전체화면 종료</span>
                    </button>
                  </div>
                </div>
              )}
              {files.length > 1 && (
                <>
                  <button
                    type="button"
                    onPointerDown={(e) => { e.stopPropagation(); showControls(); }}
                    onClick={(e) => { e.stopPropagation(); prevImage(); }}
                    aria-label="이전 이미지"
                    className="absolute left-5 top-1/2 -translate-y-1/2 w-10 h-10 bg-white/10 hover:bg-white/20 backdrop-blur-sm border border-white/15 rounded-full flex items-center justify-center text-white/70 hover:text-white transition-all z-20 shadow-lg"
                  >
                    <ChevronLeft size={18} />
                  </button>
                  <button
                    type="button"
                    onPointerDown={(e) => { e.stopPropagation(); showControls(); }}
                    onClick={(e) => { e.stopPropagation(); nextImage(); }}
                    aria-label="다음 이미지"
                    className="absolute right-5 top-1/2 -translate-y-1/2 w-10 h-10 bg-white/10 hover:bg-white/20 backdrop-blur-sm border border-white/15 rounded-full flex items-center justify-center text-white/70 hover:text-white transition-all z-20 shadow-lg"
                  >
                    <ChevronRight size={18} />
                  </button>
                </>
              )}

            </div>
          )}

        </main>
      </div>

      {/* ── 초실행관 배너 (사진 안 열렸을 때만 표시) ──────────────── */}
      {currentIndex === null && <ChoshgBanner />}

      {/* ── Drag Overlay ───────────────────────────────────────── */}
      <AnimatePresence>
        {isDragging && (
          <motion.div
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            className="absolute inset-0 z-[100] bg-[#15151f]/90 backdrop-blur-sm flex items-center justify-center pointer-events-none"
          >
            <div className="w-80 h-52 border-2 border-dashed border-blue-400/60 rounded-3xl flex flex-col items-center justify-center gap-4">
              <Upload size={36} className="text-blue-400 animate-bounce" />
              <p className="text-white/70 font-semibold text-sm">이미지를 여기에 놓으세요</p>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ── PWA Install Modal ──────────────────────────────────── */}
      <AnimatePresence>
        {showInstallInfo && (
          <motion.div
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            className="absolute inset-0 z-[110] bg-black/70 backdrop-blur-md flex items-center justify-center p-4"
            onClick={() => setShowInstallInfo(false)}
          >
            <motion.div
              initial={{ scale: 0.92, y: 16 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.92, y: 16 }}
              transition={{ type: 'spring', damping: 28, stiffness: 320 }}
              className="bg-white rounded-2xl shadow-2xl max-w-sm w-full p-7 space-y-5"
              onClick={e => e.stopPropagation()}
            >
              <div className="flex justify-between items-start">
                <div className="w-12 h-12 bg-blue-100 rounded-2xl flex items-center justify-center">
                  <Monitor size={22} className="text-blue-600" />
                </div>
                <button onClick={() => setShowInstallInfo(false)} className="p-2 hover:bg-gray-100 rounded-full transition-colors text-gray-400 hover:text-gray-600">
                  <X size={18} />
                </button>
              </div>
              <div>
                <h3 className="text-lg font-bold text-gray-900">PC 앱으로 설치하기</h3>
                <p className="text-sm text-gray-500 mt-1.5 leading-relaxed">초뷰를 데스크톱 앱으로 설치해 브라우저 없이 바로 실행하세요.</p>
              </div>
              <div className="bg-blue-50 rounded-xl p-4 space-y-2">
                <p className="text-[10px] font-bold text-blue-700 uppercase tracking-wider">{isInstallable ? '지금 설치 가능' : '설치 안내'}</p>
                {isInstallable ? (
                  <p className="text-sm text-blue-900">버튼을 눌러 지금 바로 설치하세요.</p>
                ) : (
                  <div className="space-y-1 text-xs text-blue-800 leading-relaxed">
                    <p>1. 아래 버튼으로 <strong>새 창에서 열기</strong></p>
                    <p>2. 잠시 대기 (3~5초)</p>
                    <p>3. 주소창의 <strong>[설치]</strong> 아이콘 클릭</p>
                  </div>
                )}
              </div>
              <div className="flex flex-col gap-2">
                <button
                  onClick={installPWA}
                  className={`w-full py-3.5 text-white rounded-xl text-sm font-bold shadow-lg transition-all active:scale-[0.98] ${isInstallable ? 'bg-green-600 shadow-green-500/20 hover:bg-green-700' : 'bg-blue-600 shadow-blue-500/20 hover:bg-blue-700'}`}
                >
                  {isInstallable ? '지금 설치하기' : (window.self !== window.top ? '새 창에서 열기' : '설치 안내 확인')}
                </button>
                <button onClick={() => setShowInstallInfo(false)} className="w-full py-2.5 text-gray-500 text-sm hover:bg-gray-50 rounded-xl transition-all">
                  나중에
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
