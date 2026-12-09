import { Icon } from "@getpaseo/plugin/client/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Image, Pressable, Text, View } from "react-native";
import { IMAGE_MIME_TYPES, MAX_IMAGES, type MessageImage } from "../shared/images";
import { type DraftPhoto, type PhotoError, type PhotoFile, checkPhotos, decodePhotoDataUrl } from "./photos";
import { CONTROL, CtaButton, Muted, RADIUS, SPACE, TextBox, type ViewContext } from "./ui";
import { canAttachPhotos, pickPhotoFiles, readFileAsDataUrl, watchPhotoDrops } from "./web";

// 에이전트에게 메시지를 보내는 입력에 사진(스크린샷)을 붙인다. 화면이 어떻게 보이는지는 말보다 사진 한 장이 빠르다. 붙이기는 웹과 데스크톱
// 앱에서만 한다. 파일 고르기, 붙여 넣기, 끌어 놓기는 DOM 이벤트라 client/web.ts 가 맡고, 네이티브 앱에서는 버튼과 안내를 숨긴다.

async function readPhoto(file: PhotoFile): Promise<MessageImage> {
  return decodePhotoDataUrl(await readFileAsDataUrl(file), file);
}

export interface PhotoDraft {
  photos: readonly DraftPhoto[];
  /** 보낼 때 RPC 에 넣는 모양. */
  images: MessageImage[];
  reading: boolean;
  error: PhotoError | null;
  add(files: readonly PhotoFile[]): void;
  remove(id: number): void;
  clear(): void;
}

export function usePhotos(): PhotoDraft {
  const [photos, setPhotos] = useState<readonly DraftPhoto[]>([]);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<PhotoError | null>(null);
  // 붙여 넣기와 끌어 놓기가 연달아 오면 아직 그리지 않은 상태로 한도를 잴 수 있어서, 마지막 목록과 읽는 중인지를 ref 로도 둔다.
  const latest = useRef<readonly DraftPhoto[]>([]);
  const busy = useRef(false);
  const seq = useRef(0);
  const update = (next: readonly DraftPhoto[]) => {
    latest.current = next;
    setPhotos(next);
  };
  const add = (files: readonly PhotoFile[]) => {
    if (busy.current) return;
    const problem = checkPhotos(latest.current, files);
    setError(problem);
    if (problem) return;
    busy.current = true;
    setReading(true);
    void (async () => {
      try {
        const read: DraftPhoto[] = [];
        for (const file of files) read.push({ id: (seq.current += 1), name: file.name, size: file.size, image: await readPhoto(file) });
        update([...latest.current, ...read]);
      } catch {
        setError("read");
      } finally {
        busy.current = false;
        setReading(false);
      }
    })();
  };
  return {
    photos,
    images: photos.map((photo) => photo.image),
    reading,
    error,
    add,
    remove: (id) => update(latest.current.filter((photo) => photo.id !== id)),
    clear: () => {
      update([]);
      setError(null);
    },
  };
}

/** 붙인 사진의 작은 미리보기와 빼기, 읽는 중·놓기 안내, 거절한 이유. */
function PhotoStrip({ draft, dragging, ctx }: { draft: PhotoDraft; dragging: boolean; ctx: ViewContext }) {
  const status = draft.reading ? ctx.t("photos.reading") : dragging ? ctx.t("photos.drop") : null;
  if (!status && !draft.photos.length && !draft.error) return null;
  return (
    <View style={{ gap: SPACE.sm }}>
      {status ? <Muted text={status} ctx={ctx} /> : null}
      {draft.photos.length ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE.md, paddingTop: SPACE.xs }}>
          {draft.photos.map((photo, index) => (
            <View key={photo.id}>
              <Image
                accessibilityLabel={ctx.t("photos.photo", { index: index + 1 })}
                source={{ uri: `data:${photo.image.mimeType};base64,${photo.image.data}` }}
                resizeMode="cover"
                style={{ width: 56, height: 56, borderRadius: RADIUS.sm, borderWidth: 1, borderColor: ctx.theme.colors.border, backgroundColor: ctx.theme.colors.surface0 }}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={ctx.t("photos.remove", { index: index + 1 })}
                onPress={() => draft.remove(photo.id)}
                style={({ pressed }) => ({
                  position: "absolute",
                  top: -SPACE.sm,
                  right: -SPACE.sm,
                  width: 22,
                  height: 22,
                  borderRadius: 11,
                  alignItems: "center",
                  justifyContent: "center",
                  borderWidth: 1,
                  borderColor: ctx.theme.colors.border,
                  backgroundColor: pressed ? ctx.theme.colors.surface2 : ctx.theme.colors.surface1,
                })}
              >
                <Icon name="X" size={12} color={ctx.theme.colors.foreground} />
              </Pressable>
            </View>
          ))}
        </View>
      ) : null}
      {draft.error ? <Text style={{ color: ctx.theme.colors.statusDanger, fontSize: ctx.fonts.meta }}>{ctx.t(`photos.errors.${draft.error}`)}</Text> : null}
    </View>
  );
}

/**
 * 사진을 받는 입력 묶음. 안에 넣은 글 칸에 붙여 넣거나 이 묶음 위에 끌어 놓으면 사진이 붙고, 붙인 사진은 묶음 아래에 보인다.
 * 네이티브에서는 묶음만 그린다.
 */
export function PhotoComposer({ draft, ctx, children }: { draft: PhotoDraft; ctx: ViewContext; children: ReactNode }) {
  const [dragging, setDragging] = useState(false);
  const target = useRef<View>(null);
  // 리스너는 한 번만 붙이고, 사진은 그때그때의 draft 로 더한다.
  const add = useRef(draft.add);
  add.current = draft.add;
  const enabled = canAttachPhotos();
  useEffect(() => {
    if (!enabled) return;
    return watchPhotoDrops(target.current, { onDragging: setDragging, onFiles: (files) => add.current(files) });
  }, [enabled]);
  if (!enabled) return <View style={{ gap: SPACE.md }}>{children}</View>;
  return (
    <View
      ref={target}
      style={{
        gap: SPACE.md,
        minWidth: 0,
        borderRadius: RADIUS.md,
        outlineStyle: dragging ? "dashed" : undefined,
        outlineWidth: dragging ? 2 : 0,
        outlineColor: ctx.theme.colors.accent,
        outlineOffset: 4,
      }}
    >
      {children}
      <PhotoStrip draft={draft} dragging={dragging} ctx={ctx} />
    </View>
  );
}

/** 클립 버튼. 보내는 버튼 옆에 둔다. 사진이 없을 때 카드에 줄을 더하지 않으려고 미리보기와 따로 그린다. */
export function AttachButton({ draft, ctx, disabled = false }: { draft: PhotoDraft; ctx: ViewContext; disabled?: boolean }) {
  if (!canAttachPhotos()) return null;
  const blocked = disabled || draft.reading || draft.photos.length >= MAX_IMAGES;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={ctx.t("photos.attach")}
      accessibilityState={{ disabled: blocked }}
      disabled={blocked}
      onPress={() => pickPhotoFiles(IMAGE_MIME_TYPES.join(","), draft.add)}
      style={({ pressed }) => ({
        width: CONTROL.md,
        height: CONTROL.md,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: RADIUS.md,
        borderWidth: 1,
        borderColor: ctx.theme.colors.border,
        backgroundColor: pressed ? ctx.theme.colors.surface1 : ctx.theme.colors.surface2,
        opacity: blocked ? 0.45 : 1,
      })}
    >
      <Icon name="Paperclip" size={16} color={ctx.theme.colors.foreground} />
    </Pressable>
  );
}

/** 질문 창으로 답하는 입력. Paseo 의 질문 창 답(respondToPermission)에는 사진 칸이 없어서 버튼 대신 한 줄로 알린다. */
export function PhotosUnavailable({ ctx }: { ctx: ViewContext }) {
  return canAttachPhotos() ? <Muted text={ctx.t("photos.unavailable")} ctx={ctx} /> : null;
}

/** 보낸 것에 붙었던 사진 수. 사진은 보낸 뒤 버리고 장 수만 남는다. */
export function PhotoCount({ count, ctx }: { count: number; ctx: ViewContext }) {
  return count ? <Muted text={ctx.t("photos.count", { count })} ctx={ctx} /> : null;
}

/**
 * 글을 쓰고 보내는 상자. 보내면 비운다. photos 는 받는 쪽이 사진을 받는지다. attach 면 붙일 수 있고, unavailable 이면 받는 쪽이 질문
 * 창이라 버튼 대신 한 줄로 알린다.
 */
export function InstructionBox({
  placeholder,
  submitLabel,
  onSubmit,
  busy,
  ctx,
  photos,
}: {
  placeholder: string;
  submitLabel: string;
  onSubmit(text: string, images: MessageImage[]): Promise<unknown> | void;
  busy: boolean;
  ctx: ViewContext;
  photos: "attach" | "unavailable";
}) {
  const [text, setText] = useState("");
  const draft = usePhotos();
  const attach = photos === "attach";
  const sent = () => {
    setText("");
    draft.clear();
  };
  const body = (
    <>
      <TextBox value={text} onChange={setText} placeholder={placeholder} ctx={ctx} />
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.md }}>
        <CtaButton
          label={submitLabel}
          tone="primary"
          disabled={busy || draft.reading || text.trim().length === 0}
          theme={ctx.theme}
          onPress={() => {
            const done = onSubmit(text.trim(), attach ? draft.images : []);
            if (done) void Promise.resolve(done).then(sent, () => undefined);
            else sent();
          }}
        />
        {attach ? <AttachButton draft={draft} ctx={ctx} /> : null}
      </View>
    </>
  );
  // 사진을 받지 않는 곳에서 붙여 넣기를 받으면 보이기만 하고 보내지 않는 사진이 생긴다. 그곳은 사진을 받는 묶음으로 감싸지 않는다.
  if (!attach) {
    return (
      <View style={{ gap: SPACE.md }}>
        {body}
        <PhotosUnavailable ctx={ctx} />
      </View>
    );
  }
  return (
    <PhotoComposer draft={draft} ctx={ctx}>
      {body}
    </PhotoComposer>
  );
}
