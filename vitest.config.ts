import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // 每个用例都起一个自己的端点：并发跑也不会互相抢端口
    testTimeout: 20_000,
  },
});
