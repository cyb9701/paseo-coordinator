import { z } from "zod";

/**
 * 사람이 에이전트에게 보내는 메시지에 붙이는 사진(스크린샷). Paseo 의 send 가 받는 모양({ data: base64, mimeType }) 그대로 둔다.
 * 한도는 provider 가 한 메시지에 받는 크기 안쪽으로 잡았다. 화면이 고를 때 먼저 막고(client/photos.ts), 서버가 RPC 경계에서 다시 본다.
 * 사진은 outbox 에서 보낼 때까지만 있고, 보낸 뒤 남는 기록(요청, 질문하기, 답)에는 장 수만 남긴다.
 */
export const IMAGE_MIME_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export const MAX_IMAGES = 4;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_IMAGES_BYTES = 12 * 1024 * 1024;

/** base64 글자 수에서 원래 바이트 수. 디코드하지 않고 센다. */
export function decodedBytes(data: string): number {
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return (data.length / 4) * 3 - padding;
}

export const imageSchema = z
  .object({
    mimeType: z.enum(IMAGE_MIME_TYPES),
    // 정규식을 돌리기 전에 길이로 먼저 자른다. 한도보다 큰 글은 읽어 볼 필요가 없다.
    data: z
      .string()
      .min(4)
      .max(4 * Math.ceil(MAX_IMAGE_BYTES / 3))
      .regex(/^[A-Za-z0-9+/]+={0,2}$/, "Image data must be base64.")
      .refine((data) => data.length % 4 === 0, "Image data must be base64."),
  })
  .refine((image) => decodedBytes(image.data) <= MAX_IMAGE_BYTES, `Each image must be at most ${MAX_IMAGE_BYTES} bytes.`);
export type MessageImage = z.output<typeof imageSchema>;

export const imagesSchema = z
  .array(imageSchema)
  .max(MAX_IMAGES)
  .refine((images) => images.reduce((sum, image) => sum + decodedBytes(image.data), 0) <= MAX_IMAGES_BYTES, `Images must total at most ${MAX_IMAGES_BYTES} bytes.`)
  .default([]);
