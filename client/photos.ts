import { IMAGE_MIME_TYPES, MAX_IMAGES, MAX_IMAGE_BYTES, MAX_IMAGES_BYTES, type MessageImage } from "../shared/images";

/** 보내기 전에 고른 사진. 미리보기와 '빼기'에 이름과 크기를 함께 둔다. */
export interface DraftPhoto {
  id: number;
  name: string;
  size: number;
  image: MessageImage;
}

export type PhotoError = "format" | "count" | "size" | "total" | "read";

/** 브라우저 File 중 검사에 쓰는 칸. DOM 타입 없이 시험하려고 모양만 적었다. */
export interface PhotoFile {
  readonly name: string;
  readonly type: string;
  readonly size: number;
}

/** 파일 종류. 붙여 넣은 스크린샷은 type 이 비어 오기도 해서 확장자로도 본다. */
export function photoType(file: Pick<PhotoFile, "type" | "name">): MessageImage["mimeType"] | null {
  const suffix = file.name.split(".").pop()?.toLowerCase() ?? "";
  const type = file.type || ({ png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp" } as Record<string, string>)[suffix];
  return IMAGE_MIME_TYPES.find((allowed) => allowed === type) ?? null;
}

/**
 * 고른 파일을 더해도 되는지. 서버도 같은 한도로 거절하지만, 몇 MB 를 읽어 보낸 뒤 거절당하면 사람은 왜 안 갔는지 늦게 안다. 고르는 순간
 * 막고 이유를 보인다. 한 번에 고른 파일은 모두 받거나 모두 받지 않는다. 일부만 받으면 어느 것이 빠졌는지 찾아야 한다.
 */
export function checkPhotos(existing: readonly Pick<DraftPhoto, "size">[], files: readonly PhotoFile[]): PhotoError | null {
  if (files.some((file) => !photoType(file))) return "format";
  if (existing.length + files.length > MAX_IMAGES) return "count";
  if (files.some((file) => !file.size || file.size > MAX_IMAGE_BYTES)) return "size";
  const total = [...existing, ...files].reduce((sum, file) => sum + file.size, 0);
  return total > MAX_IMAGES_BYTES ? "total" : null;
}

/**
 * 읽은 data URL 을 Paseo 가 받는 모양(base64)으로 바꾼다. 파일 읽기는 client/web.ts 가 한다.
 * base64 로 푼 길이가 파일 크기와 다르면 잘린 것으로 보고 실패한다.
 */
export function decodePhotoDataUrl(url: string, file: PhotoFile): MessageImage {
  const mimeType = photoType(file);
  if (!mimeType) throw new Error("format");
  const data = url.slice(url.indexOf(",") + 1);
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  if (!url.includes(";base64,") || data.length % 4 !== 0 || (data.length / 4) * 3 - padding !== file.size) throw new Error("read");
  return { mimeType, data };
}
