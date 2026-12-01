import { useRpc } from "@getpaseo/plugin/client";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { View } from "react-native";
import type { MessageImage } from "../shared/images";
import { type Todo, todoDismissRpc, todoDoneRpc } from "../shared/model";
import { AttachButton, PhotoComposer, usePhotos } from "./composer";
import { useCardAgent } from "./coordinator-view";
import { OpenAgentButton, agentHead } from "./permission-cards";
import { Markdown } from "./markdown-view";
import { AnswerRow, InboxCard } from "./project-chip";
import { CodeBox, CtaButton, ErrorLine, SPACE, TextBox, type ViewContext, lineHeight } from "./ui";

/**
 * 에이전트가 사람에게 맡긴 일 한 건(명령 실행, secret 등록, 업체에 계정 요청 등). 제목이 할 일이고, 그 아래 설명과 그대로 실행할 명령이다.
 * 에이전트는 기다리지 않고 진행했으므로, '했음'을 누르면 카드를 닫고 덧붙인 말과 함께 했다고 알린다. 에이전트가 쉴 때 받는다.
 * 질문 찾기가 메시지에서 뽑은 일은 모델이 읽은 것이라 틀릴 수 있어서 머리에 그렇다고 적는다. 틀렸으면 '내리기'로 알리지 않고 닫는다.
 */
export function TodoCard({ todo, ctx }: { todo: Todo; ctx: ViewContext }) {
  const doneCall = useRpc(todoDoneRpc);
  const dismissCall = useRpc(todoDismissRpc);
  const done = useMutation({ mutationFn: (input: { note: string; images: MessageImage[] }) => doneCall({ id: todo.id, ...input }) });
  const dismiss = useMutation({ mutationFn: () => dismissCall({ id: todo.id }) });
  const [note, setNote] = useState("");
  const photos = usePhotos();
  const agent = useCardAgent(todo.agentId, todo.workspaceId, todo.at, ctx);
  // 보낸 뒤 상태가 다시 오기 전까지 카드가 남아 있다. 그동안 다시 눌러 같은 알림이 두 번 가지 않게 막는다.
  const busy = done.isPending || done.isSuccess || dismiss.isPending || dismiss.isSuccess;
  return (
    <InboxCard head={agentHead("todo", todo.title, agent, { extra: todo.source === "judge" ? ctx.t("todo.fromMessage") : null, markdown: true })} ctx={ctx}>
      <Markdown source={todo.detail} lines={3} ctx={ctx} style={{ color: ctx.theme.colors.foreground, fontSize: ctx.fonts.body, lineHeight: lineHeight(ctx.fonts.body, "body") }} />
      {todo.command ? <CodeBox text={todo.command} ctx={ctx} maxHeight={160} /> : null}
      <PhotoComposer draft={photos} ctx={ctx}>
        <AnswerRow
          ctx={ctx}
          input={<TextBox value={note} onChange={setNote} placeholder={ctx.t("todo.notePlaceholder")} ctx={ctx} lines={1} />}
          action={
            <>
              <AttachButton draft={photos} disabled={busy} ctx={ctx} />
              <CtaButton label={ctx.t("todo.done")} tone="primary" disabled={busy || photos.reading} theme={ctx.theme} onPress={() => done.mutate({ note, images: photos.images })} />
            </>
          }
        />
      </PhotoComposer>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.md }}>
        <CtaButton label={ctx.t("todo.dismiss")} disabled={busy} theme={ctx.theme} onPress={() => dismiss.mutate()} />
        <OpenAgentButton agent={agent} ctx={ctx} />
      </View>
      <ErrorLine error={done.error ?? dismiss.error} ctx={ctx} />
    </InboxCard>
  );
}
