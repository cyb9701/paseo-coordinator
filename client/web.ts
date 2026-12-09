import { Platform } from "react-native";

// 브라우저(web·데스크톱 앱)에서만 있는 기능을 이 파일에 모은다. 플러그인 클라이언트는 iOS·Android 에서도 돌기 때문에
// DOM 을 다른 파일에서 쓰면 휴대폰에서 깨진다. 모든 export 는 Platform.OS === "web" 일 때만 일하고 네이티브에서는 아무것도 하지 않는다.
//
// 이 플러그인은 DOM 라이브러리 없이 타입 검사한다(tsconfig 의 lib 는 ES2023). 이 파일이 쓰는 것만 선언한다.

/** 브라우저 File 중 쓰는 칸만. 사진 크기 검사와 읽기에 쓴다. */
export interface WebFile {
  readonly name: string;
  readonly type: string;
  readonly size: number;
}

interface WebDataTransfer {
  readonly files?: ArrayLike<WebFile> | null;
  readonly items?: ArrayLike<{ readonly kind: string; getAsFile(): WebFile | null }> | null;
  readonly types?: ArrayLike<string> | null;
  dropEffect: string;
}

interface WebDragEvent {
  readonly dataTransfer: WebDataTransfer | null;
  readonly relatedTarget: unknown;
  preventDefault(): void;
}

interface WebClipboardEvent {
  readonly clipboardData: WebDataTransfer | null;
  preventDefault(): void;
}

interface WebElement {
  addEventListener(type: string, listener: (event: never) => void): void;
  removeEventListener(type: string, listener: (event: never) => void): void;
  contains(other: unknown): boolean;
}

interface WebFileInput {
  type: string;
  multiple: boolean;
  accept: string;
  value: string;
  readonly files: ArrayLike<WebFile> | null;
  onchange: (() => void) | null;
  click(): void;
}

interface WebFileReader {
  readonly result: unknown;
  onload: (() => void) | null;
  onerror: (() => void) | null;
  onabort: (() => void) | null;
  readAsDataURL(file: WebFile): void;
}

declare const document: { createElement(tag: "input"): WebFileInput } | undefined;
declare const FileReader: (new () => WebFileReader) | undefined;

/**
 * 사진을 붙일 수 있는지. 파일 고르기, 붙여 넣기, 끌어 놓기가 모두 DOM 이벤트라 네이티브 앱에는 같은 길이 없다.
 * 그곳에서는 버튼과 안내를 숨긴다.
 */
export function canAttachPhotos(): boolean {
  return Platform.OS === "web" && typeof document !== "undefined" && typeof FileReader !== "undefined";
}

/** 파일을 data URL 로 읽는다. 내용 검사는 photos.ts 의 decodePhotoDataUrl 이 한다. */
export function readFileAsDataUrl(file: WebFile): Promise<string> {
  if (!canAttachPhotos() || typeof FileReader === "undefined") return Promise.reject(new Error("read"));
  const Reader = FileReader;
  return new Promise<string>((resolve, reject) => {
    const reader = new Reader();
    reader.onload = () => (typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("read")));
    reader.onerror = reader.onabort = () => reject(new Error("read"));
    reader.readAsDataURL(file);
  });
}

/** 붙여 넣거나 끌어 놓은 파일. 브라우저마다 files 와 items 중 한쪽만 채우기도 해서 둘 다 본다. */
function transferredFiles(data: WebDataTransfer | null): WebFile[] {
  if (!data) return [];
  const files = Array.from(data.files ?? []);
  if (files.length) return files;
  return Array.from(data.items ?? [])
    .filter((item) => item.kind === "file")
    .map((item) => item.getAsFile())
    .filter((file): file is WebFile => file !== null);
}

/** 끌고 오는 것이 파일인지. 브라우저는 놓기 전까지 파일 목록을 숨기고 종류만 알려 준다. */
function carriesFiles(data: WebDataTransfer | null): boolean {
  return Array.from(data?.types ?? []).some((type) => type === "Files" || type.startsWith("image/"));
}

// 고르는 창이 열려 있는 동안 input 이 회수되면 change 가 오지 않는 브라우저가 있다. 마지막 input 을 잡아 둔다.
let pendingInput: WebFileInput | null = null;

/** 파일 고르기 창을 연다. 고르면 onFiles 를 부르고, 취소하면 아무것도 하지 않는다. */
export function pickPhotoFiles(accept: string, onFiles: (files: WebFile[]) => void): void {
  if (!canAttachPhotos() || typeof document === "undefined") return;
  const input = document.createElement("input");
  input.type = "file";
  input.multiple = true;
  input.accept = accept;
  input.onchange = () => {
    const files = Array.from(input.files ?? []);
    if (pendingInput === input) pendingInput = null;
    if (files.length) onFiles(files);
  };
  pendingInput = input;
  input.click();
}

export interface PhotoDropHandlers {
  onDragging(dragging: boolean): void;
  onFiles(files: WebFile[]): void;
}

function isElement(node: unknown): node is WebElement {
  if (typeof node !== "object" || node === null) return false;
  const candidate = node as Partial<WebElement>;
  return typeof candidate.addEventListener === "function" && typeof candidate.removeEventListener === "function" && typeof candidate.contains === "function";
}

/**
 * node 위에 끌어 놓거나 node 안의 글 칸에 붙여 넣은 사진을 받는다. node 는 RN View 의 ref 다. RN-web 에서 View 의 ref 는 DOM 요소다.
 * 돌려준 함수로 리스너를 뗀다.
 */
export function watchPhotoDrops(node: unknown, handlers: PhotoDropHandlers): () => void {
  if (!canAttachPhotos() || !isElement(node)) return () => {};
  const element = node;
  const over = (event: WebDragEvent) => {
    if (!carriesFiles(event.dataTransfer)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    handlers.onDragging(true);
  };
  const leave = (event: WebDragEvent) => {
    // 안쪽 요소 사이를 지날 때도 dragleave 가 온다. 묶음 밖으로 나갔을 때만 끈다.
    if (!event.relatedTarget || !element.contains(event.relatedTarget)) handlers.onDragging(false);
  };
  const drop = (event: WebDragEvent) => {
    if (!carriesFiles(event.dataTransfer)) return;
    // 글 칸 위에 놓아도 브라우저가 파일 이름을 글로 넣거나 파일을 열지 않게 막는다.
    event.preventDefault();
    handlers.onDragging(false);
    const files = transferredFiles(event.dataTransfer);
    if (files.length) handlers.onFiles(files);
  };
  const paste = (event: WebClipboardEvent) => {
    const files = transferredFiles(event.clipboardData);
    if (!files.length) return;
    // 스크린샷만 붙여 넣으면 글 칸에 아무것도 들어가지 않게 막는다. 글과 함께 복사한 것이면 글은 그대로 붙는다.
    if (!Array.from(event.clipboardData?.types ?? []).includes("text/plain")) event.preventDefault();
    handlers.onFiles(files);
  };
  element.addEventListener("dragover", over);
  element.addEventListener("dragleave", leave);
  element.addEventListener("drop", drop);
  element.addEventListener("paste", paste);
  return () => {
    element.removeEventListener("dragover", over);
    element.removeEventListener("dragleave", leave);
    element.removeEventListener("drop", drop);
    element.removeEventListener("paste", paste);
  };
}
