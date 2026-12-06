<div align="center">

# Coordinator for Paseo

**여러 코딩 에이전트 가운데 사람이 볼 것만 모아 줍니다.**

코딩 에이전트를 지켜보고, 사람이 정해야 할 결정·권한 요청·질문·에러를<br>
가져오는 [Paseo](https://paseo.sh) 플러그인입니다.

[![Paseo](https://img.shields.io/badge/Paseo-%E2%89%A50.18.0-black)](https://paseo.sh)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

[English](README.md) · **한국어**

</div>

![진행 현황: 워크스페이스마다 한 행, 나를 기다리는 정도에 따라 나뉜 에이전트 카드](assets/progress.png)

## 왜 필요한가

에이전트가 코드를 쓰면 병목은 사람입니다. 사람은 바뀐 상황을 이해하고, 사람만 할 수 있는 결정을 내리고, 틀린 길로 간 에이전트를 고쳐야 합니다. Coordinator 는 긴 대화를 짧은 카드로 바꿔서 이 일을 빠르고 정확하게 하게 합니다.

- **나에게 필요한 것만.** 멈춘 결정, 권한 요청, 질문, 에러, 나만 할 수 있는 일만 옵니다.
- **에이전트가 쓴 원문 그대로.** 질문과 선택지는 에이전트가 쓴 그대로 보입니다.
- **사실은 모델이 아니라 기록에서.** 가정, 되돌리기 어려운 변경, 겹치는 파일, 실패한 체크는 기록, Paseo, git 에서 가져옵니다.
- **확인할 결정 기록.** 에이전트가 스스로 내린 결정을 근거, 가정, diff 와 함께 한곳에서 보고 되돌리거나 방향을 바꿉니다.

## 기능

| | |
| --- | --- |
| **인박스** | `내 결정 필요`, `내가 할 일`, `확인 필요`. 오래 기다린 카드가 먼저 옵니다. |
| **결정 카드** | 출처가 붙은 배경 줄, 놓치면 안 되는 것, 그다음 에이전트의 질문과 선택지를 보여 줍니다. |
| **코디네이터** | 턴이 끝날 때마다 나를 기다리는 세션을 찾고, 나만 할 수 있는 일을 뽑고, 완료 보고를 대화와 대조합니다. |
| **사실 대신 답하기** | 브랜치, PR, 바뀐 파일을 묻는 에이전트에게 모델이 아니라 Paseo 와 git 에서 읽은 값으로 답합니다. |
| **진행 현황** | 이 host 의 모든 에이전트를 워크스페이스별로 PR 상태, 결정, 바뀐 파일과 함께 보여 줍니다. |
| **추가 요청** | 진행 중인 워크스페이스에 일을 더 맡깁니다. 쉬는 에이전트는 바로, 일하는 에이전트는 턴이 끝난 뒤 받습니다. |

<p>
  <img src="assets/inbox.png" alt="인박스: 배경 줄, 놓치면 안 되는 것, 에이전트의 질문과 선택지가 있는 멈춘 결정 카드" width="49%">
  <img src="assets/review.png" alt="내가 할 일, 맞음·되돌리기·바꿔서 다시 버튼이 있는 확인 필요, 대신 답한 사실" width="49%">
</p>

## 동작 방식

```
에이전트가 내 메시지와 저장소로 정해지지 않은 선택을 만남
  └─ record_decision → 플러그인이 판정
       ├─ 멈춤  범위, 데이터 구조, 인터페이스, 사용자에게 보이는 동작,
       │        되돌리기 어려움, 가정에 기댐
       │        → 에이전트가 한 번에 묻고 기다림 → `내 결정 필요` 카드
       └─ 진행  기록만 함 → `확인 필요`에 한 줄
```

지켜보는 프로젝트의 에이전트는 도구 네 개를 받습니다. `record_decision`, `add_followup`(나중에 할 일), `request_action`(나만 할 수 있는 일), `report_work`(마침 또는 막힘)입니다. 턴이 끝날 때마다 숨은 코디네이터가 대화를 읽고, 도구로 잡지 못한 것을 채웁니다.

코디네이터는 에이전트를 띄우거나, 대신 승인하거나, PR 을 머지하거나, 브랜치를 정리하지 않습니다. 일의 계획과 지시는 여전히 사람이 합니다.

자세한 동작과 한계는 [OVERVIEW.ko.md](OVERVIEW.ko.md)를 보세요.

## 시작하기

**요구사항:** 플러그인이 켜진 Paseo 0.18.0 이상, 지켜볼 프로젝트의 `git`. macOS 에서 Claude 에이전트로 확인했습니다.

1. 플러그인을 설치하세요.

   ```bash
   paseo plugin install github:cyb9701/paseo-coordinator
   ```

2. 사이드바에서 **Coordinator** 를 여세요.
3. **설정**에서 지켜볼 프로젝트를 고르세요.

그 프로젝트에서 새로 열린 세션은 열릴 때 도구를 받습니다. 이미 열린 세션은 다시 열릴 때 받습니다. 프로젝트를 고르지 않으면 플러그인은 어떤 세션도 바꾸지 않습니다.

## 개인정보

- 상태는 `~/.paseo/plugin-data/paseo-coordinator/state.json`(또는 `$PASEO_HOME` 아래)에 있고, 내 계정만 읽을 수 있습니다.
- 플러그인은 읽기 전용 `git` 명령만 실행합니다. GitHub 를 직접 부르지 않습니다.
- 숨은 코디네이터와 요약 에이전트는 도구 없이, 또는 플러그인이 모든 권한 요청을 거절하는 모드로 돕니다.

자세한 내용은 [읽는 것, 실행하는 것, 저장하는 것](OVERVIEW.ko.md#읽는-것-실행하는-것-저장하는-것)을 보세요.

## 문서

| 문서 | 내용 |
| --- | --- |
| [OVERVIEW.ko.md](OVERVIEW.ko.md) · [English](OVERVIEW.md) | 전체 동작, 화면, 데이터, 한계 |
| [RULES.md](RULES.md) | 에이전트가 기록하는 것과 멈추는 때 |
| [DESIGN.md](DESIGN.md) | 역할, 화면, 데이터, Paseo hook |

## 개발

```bash
npm ci
npm run typecheck
npm test
paseo plugin install /absolute/path/to/paseo-coordinator
paseo plugin reload paseo-coordinator   # 바꿀 때마다
```

빌드 단계가 없고, Paseo 가 주는 것 밖의 런타임 의존성도 없습니다. [Marked](https://github.com/markedjs/marked) 는 `client/vendor/marked/` 에 들어 있습니다([고지](THIRD_PARTY_NOTICES.md)). 릴리스는 conventional commit 으로 만드는 `vX.Y.Z` 태그입니다.

## 라이선스

[MIT](LICENSE)
