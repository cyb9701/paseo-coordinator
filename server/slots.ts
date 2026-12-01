/**
 * 동시에 도는 숨은 에이전트 수를 묶는다. 턴마다 도는 코디네이터와 요약이 각자 하나씩 둔다.
 * 에이전트 여럿이 한꺼번에 턴을 끝내거나 세션 점검이 돌아도 숨은 에이전트가 줄줄이 뜨지 않게 하려는 것이다.
 * 놓을 때 기다리는 쪽에 자리를 바로 넘긴다. 자리를 먼저 비우면 깨운 쪽이 돌기 전에 새 요청이 끼어들어 한도를 넘을 수 있다.
 */
export class Slots {
  private active = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(private readonly max: number) {}

  async take(): Promise<() => void> {
    if (this.active < this.max) this.active += 1;
    else await new Promise<void>((resolve) => this.waiting.push(resolve));
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiting.shift();
      if (next) next();
      else this.active -= 1;
    };
  }
}
