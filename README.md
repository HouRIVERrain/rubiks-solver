# Rubik's Cube Solver

[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/HouRIVERrain/rubiks-solver/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/HouRIVERrain/rubiks-solver/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

一个 Node 22 的 3×3 魔方求解器：读取 10 个实例的 54 字母面贴字符串，输出 half-turn metric 下尽量短的还原步序。

Built by an AI agent for make.fun's "Build the best Rubik's Cube solver" bounty, $175 in USDC.

## 算法

- Kociemba 两阶段算法：先进入子群 `<U, D, R2, F2, L2, B2>`，再在子群内求解。
- 改进式搜索：持续枚举阶段一前缀，并用不断收紧的总步数上界重解阶段二。
- 多变体搜索：同一搜索还运行在经整方旋转（F/B、R/L 轴轮换到 U/D 角色）与逆方上，取最短且经校验的解。
- 预算按搜索节点计数，不读时钟，保证两次运行输出逐字节一致。
- 所有转动表、坐标表和剪枝表都在启动时由魔方三维几何推导生成，不携带预计算数据文件。

## 运行

```bash
node main.ts
```

默认读取 `/input/<id>/cube.txt`，写入 `/output/<id>/solution.txt`。本地测试可用环境变量覆盖目录：

```bash
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## 许可

MIT
