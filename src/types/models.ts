export type NavTab = 'home' | 'library' | 'search';

export type ProjectColorId =
  | 'lavender'
  | 'coral'
  | 'mint'
  | 'amber'
  | 'sky'
  | 'sage'
  | 'pink'
  | 'slate';

export type ProjectIconId =
  | 'body'
  | 'pulse'
  | 'medkit'
  | 'book'
  | 'bandage'
  | 'heart'
  | 'flask'
  | 'graduation'
  | 'clipboard'
  | 'heartPulse'
  | 'apple'
  | 'lightbulb';

export type FileKind = 'notebook' | 'pdf' | 'photo' | 'scan';

export type OriginalFormat =
  | 'pdf'
  | 'docx'
  | 'pptx'
  | 'xlsx'
  | 'doc'
  | 'ppt'
  | 'image'
  | 'txt'
  | 'notebook'
  | 'scan';

export type ContentFilterKind = 'all' | 'notebook' | 'pdf' | 'photo' | 'scan';

export type PaperTemplateId = 'blank' | 'lined' | 'grid' | 'dotted' | 'cornell';

export type PaperColorId = 'white' | 'warm' | 'cream' | 'lightGrey' | 'dark';

export type PageSizeId = 'a4' | 'letter' | 'square';

export type EditorTool =
  | 'pen'
  | 'smartPen'
  | 'eraser'
  | 'text'
  | 'select'
  | 'edit'
  | 'hand';

export type EraserMode = 'stroke' | 'pixel';

export type ShapeKind = 'rect' | 'ellipse' | 'line' | 'arrow';

export type FontChipId =
  | 'sans'
  | 'serif'
  | 'mono'
  | 'handwriting'
  | 'boldDisplay'
  | 'comic'
  | 'rounded'
  | 'elegant'
  | 'typewriter'
  | 'marker';

export type ThemeMode = 'system' | 'light' | 'dark';

export type ReadingMode = 'scroll' | 'pageTurn';

export type PageTurnDirection = 'ltr' | 'rtl';

export type WallpaperKind = 'coverGlow' | 'preset' | 'photo' | 'solid' | 'gradient';

export interface WallpaperConfig {
  kind: WallpaperKind;
  presetId?: string;
  blobId?: string;
  solidHex?: string;
  gradientId?: string;
  dim: number; // 0..80 (%)
  blur: number; // 0..32 (px)
  autoContrast: boolean;
}

export type WidgetKind =
  | 'clock'
  | 'date'
  | 'sticky'
  | 'quote'
  | 'countdown'
  | 'todo'
  | 'photo'
  | 'timer'
  | 'shortcut';

export type WidgetSize = 'small' | 'medium' | 'large';

export interface WidgetTodoItem {
  id: string;
  text: string;
  done: boolean;
}

export interface HomeWidget {
  id: string;
  kind: WidgetKind;
  size: WidgetSize;
  order: number;
  title?: string;
  text?: string;
  author?: string;
  colorHex?: string;
  targetDate?: string; // YYYY-MM-DD for countdown widget
  todos?: WidgetTodoItem[];
  photoBlobId?: string;
  timerMinutes?: number;
  shortcutFileId?: string;
}

export interface StrokePoint {
  x: number;
  y: number;
  pressure: number;
  t: number;
}

export interface StrokeElement {
  id: string;
  type: 'stroke';
  tool: 'pen' | 'highlighter';
  points: StrokePoint[];
  color: string;
  width: number;
  opacity: number;
  zIndex: number;
  locked: boolean;
}

export interface ShapeElement {
  id: string;
  type: 'shape';
  shapeKind: ShapeKind;
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
  color: string;
  strokeWidth: number;
  opacity: number;
  zIndex: number;
  locked: boolean;
}

export interface TextElement {
  id: string;
  type: 'text';
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
  text: string;
  fontChip: FontChipId;
  fontSize: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  align: 'left' | 'center' | 'right';
  color: string;
  bgColor: string;
  preset: 'heading' | 'body';
  sourceLabel?: string;
  zIndex: number;
  locked: boolean;
}

export interface ImageCropRect {
  x: number; // 0..1 normalized
  y: number;
  w: number;
  h: number;
}

export interface ImageElement {
  id: string;
  type: 'image';
  blobId: string;
  x: number;
  y: number;
  w: number;
  h: number;
  naturalW: number;
  naturalH: number;
  rotation: number;
  crop: ImageCropRect | null;
  aspectLocked: boolean;
  flipX: boolean;
  flipY: boolean;
  opacity: number;
  brightness?: number; // 100 = normal (50..160)
  contrast?: number; // 100 = normal (50..160)
  sourceLabel?: string;
  zIndex: number;
  locked: boolean;
}

export interface StickyElement {
  id: string;
  type: 'sticky';
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
  text: string;
  bgColor: string;
  fontChip?: FontChipId;
  fontSize?: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  align?: 'left' | 'center' | 'right';
  color?: string;
  sourceLabel?: string;
  zIndex: number;
  locked: boolean;
}

export type PageElement =
  | StrokeElement
  | ShapeElement
  | TextElement
  | ImageElement
  | StickyElement;

export interface PdfTextAnnotation {
  id: string;
  kind: 'highlight' | 'underline';
  color: string;
  text: string;
  rects: { x: number; y: number; w: number; h: number }[];
  locked?: boolean;
  createdAt: number;
}

export interface StudyPage {
  id: string;
  fileId: string;
  order: number;
  width: number;
  height: number;
  template: PaperTemplateId;
  paperColor: PaperColorId;
  sizeId: PageSizeId;
  rotationDeg?: number; // 0 | 90 | 180 | 270
  pdfPageNumber?: number;
  pdfBlobId?: string;
  sourceSlideNumber?: number; // 1-based original PPTX slide number
  sourceSectionIndex?: number; // 0-based original DOCX/TXT section index
  bgImageBlobId?: string;
  elements: PageElement[];
  pdfAnnotations: PdfTextAnnotation[];
  pdfTextContent?: string;
  ocrText?: string;
  bookmarked?: boolean;
  updatedAt: number;
}

export interface ProjectTopic {
  id: string;
  projectId: string;
  name: string;
  order: number;
  createdAt: number;
}

export interface Project {
  id: string;
  name: string;
  color: ProjectColorId;
  icon: ProjectIconId;
  archived: boolean;
  isFavorite?: boolean;
  order: number;
  createdAt: number;
  updatedAt: number;
}

export interface StudyFile {
  id: string;
  projectId: string | null; // null = "No subject"
  topicId: string | null;
  title: string;
  kind: FileKind;
  archived: boolean;
  pageIds: string[];
  activePageId?: string;
  pdfBlobId?: string;
  originalBlobId?: string;
  originalFormat?: OriginalFormat;
  originalFileName?: string;
  originalMimeType?: string;
  thumbBlobId?: string;
  dominantColorHex?: string;
  originalFileMeta?: { blobId: string; width: number; height: number }[];
  template: PaperTemplateId;
  paperColor: PaperColorId;
  sizeId: PageSizeId;
  readingMode?: ReadingMode;
  lastPageIndex?: number;
  lastScrollOffsetY?: number;
  lastZoom?: number;
  lastOpenedAt: number;
  createdAt: number;
  updatedAt: number;
}

export interface StoredBlob {
  id: string;
  mimeType: string;
  data: Blob;
  size: number;
  createdAt: number;
}

export interface AppSettings {
  id: 'app';
  schemaVersion: number;
  themeMode: ThemeMode;
  wallpaper: WallpaperConfig;
  widgets: HomeWidget[];
  miniBarDismissedFileId?: string | null;
  fingerDrawsDefault: boolean;
  shapeSnapEnabled: boolean;
  lastColor: string;
  lastPenWidth: number;
  lastBackupAt?: number;
  defaultNotebookReadingMode?: ReadingMode;
  defaultDocumentReadingMode?: ReadingMode;
  pageTurnDirection?: PageTurnDirection;
  pageTurnSoundEnabled?: boolean;
  pageTurnHapticsEnabled?: boolean;
  performanceMode?: boolean;
}

export interface SearchHit {
  id: string;
  kind: 'project' | 'topic' | 'file' | 'content';
  title: string;
  subtitle: string;
  snippet?: string;
  projectId: string | null;
  fileId?: string;
  pageIndex?: number;
}
