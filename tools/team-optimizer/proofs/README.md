# Доказательства top-1 для экспортированных задач отряда

Скрипты работают с точной формой задачи (`data/*.exact.json`): прямолинейной
формулой цели от агрегатов участников, доменами по слотам, правилами сетов и
статами артефактов. Её пишет
[`teamProblemDump.test.ts`](../../../libs/gi/ui/src/experiments/teamProblemDump.test.ts)
из файла кнопки «Export problem», предварительно сверяя формулу со штатным
калькулятором на случайных отрядах (листья цели — отдельные выходы).

```powershell
$env:GO_TEAM_PROBLEM = 'C:\...\team-problem_....json'; $env:GO_TEAM_EXACT_DUMP = 'tools\team-optimizer\proofs\data\new.exact.json'; node node_modules\vitest\vitest.mjs run --config libs\gi\ui\vitest.config.mts src\experiments\teamProblemDump.test.ts
```

## Доказанные задачи

| Задача | Цель | Рекорд | Скрипт |
| --- | --- | --- | --- |
| `team_64` (Нефер) | `(N + C) · ERM_C · ERM_L` | 12 834 775.715 | `nefer-bound.mjs` (~10 мин) |
| `team_77` (Митя) | `(M + O) · (1 + Fav)` | 17 043 983.703 | `mitya-bound.mjs` (~10 мин) |

```powershell
node tools\team-optimizer\proofs\nefer-bound.mjs
```

```powershell
node tools\team-optimizer\proofs\mitya-bound.mjs
```

Скрипт проверяет допустимость и значение рекорда, форму цели и свёртки
участников, затем строит верхнюю границу и завершается строкой `PROVEN`,
если ни один допустимый отряд не превосходит рекорд больше чем на `1e-9`
(относительно). Ход рассуждения — в
[TEAM_OPTIMIZER.md](../../../TEAM_OPTIMIZER.md).

## Остальные файлы

- `lib.mjs` — загрузка задачи, точный лучший билд участника (ветви и
  границы с точным перебором уровней сетов), проверка дополнимости по
  правилам сетов, доминирование артефактов, координатный спуск.
- `completer-check.mjs` — проверка дополнимости против полного перебора.
- `descend.mjs`, `kick.mjs` — поиск рекордов: координатный спуск от текущих
  сборок и «встряска с починкой» (участник берёт лучший билд без учёта
  чужих артефактов, потерявшие предметы переоптимизируются, затем спуск).
