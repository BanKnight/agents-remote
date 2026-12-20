import { describe, expect, test } from "bun:test";
import { parseTodoDetails } from "./todo-tool-ui";

describe("parseTodoDetails", () => {
  test("非法 / 空 details 形状返回 null（降级为普通结果文本）", () => {
    expect(parseTodoDetails(undefined)).toBeNull();
    expect(parseTodoDetails(null)).toBeNull();
    expect(parseTodoDetails("x")).toBeNull();
    expect(parseTodoDetails({})).toBeNull();
    expect(parseTodoDetails({ action: "list" })).toBeNull();
    expect(parseTodoDetails({ todos: "not-array" })).toBeNull();
  });

  test("归一化 todos：status 枚举、id 转 string、activeForm 可选、跳过非对象/无 text 项", () => {
    const parsed = parseTodoDetails({
      action: "add",
      todos: [
        { id: 1, text: "写测试", status: "pending" },
        { id: 2, text: "跑测试", status: "in_progress", activeForm: "正在跑测试" },
        { id: 3, text: "提交", status: "completed" },
        { id: 4, text: "坏项" },
        null,
        { id: 5 },
      ],
      nextId: 6,
    });
    expect(parsed).toEqual({
      action: "add",
      todos: [
        { id: "1", text: "写测试", status: "pending" },
        { id: "2", text: "跑测试", status: "in_progress", activeForm: "正在跑测试" },
        { id: "3", text: "提交", status: "completed" },
        { id: "4", text: "坏项", status: "pending" },
      ],
    });
  });

  test("旧版 done 布尔形状归一为 completed / pending", () => {
    const parsed = parseTodoDetails({
      todos: [
        { id: 1, text: "旧完成", done: true },
        { id: 2, text: "旧未完成", done: false },
      ],
    });
    expect(parsed?.todos.map((t) => t.status)).toEqual(["completed", "pending"]);
  });

  test("失败工具调用：details 带 error 无 todos 仍可解析（错误行）", () => {
    const parsed = parseTodoDetails({ action: "start", error: "Todo 9 not found" });
    expect(parsed).toEqual({ action: "start", todos: [], error: "Todo 9 not found" });
  });

  test("空列表（clear 后）→ todos: []，不是 null", () => {
    const parsed = parseTodoDetails({ action: "clear", todos: [], nextId: 1 });
    expect(parsed).toEqual({ action: "clear", todos: [] });
  });

  test("超出渲染上限的 todos 折叠计数", () => {
    const raw = Array.from({ length: 105 }, (_, i) => ({
      id: i + 1,
      text: `t${i}`,
      status: "pending",
    }));
    const parsed = parseTodoDetails({ todos: raw });
    expect(parsed?.todos.length).toBe(100);
    expect(parsed?.omittedTodos).toBe(5);
  });

  test("超长 text / error 截断并加省略号；ANSI 控制序列剥离", () => {
    const parsed = parseTodoDetails({
      action: "add",
      todos: [{ id: 1, text: "\u001b[31m" + "字".repeat(600) }],
      error: "\u001b[1m" + "e".repeat(600),
    });
    expect(parsed?.todos[0]?.text.length).toBe(501);
    expect(parsed?.todos[0]?.text.startsWith("字")).toBe(true);
    expect(parsed?.todos[0]?.text.endsWith("…")).toBe(true);
    expect(parsed?.error?.length).toBe(501);
    expect(parsed?.error?.startsWith("e")).toBe(true);
  });

  test("仅含 ANSI 控制序列的 text 剥离后为空 → 跳过该条（不渲染空行）", () => {
    const parsed = parseTodoDetails({
      todos: [
        { id: 1, text: "\u001b[31m\u001b[0m", status: "pending" },
        { id: 2, text: "有效项", status: "pending" },
      ],
    });
    expect(parsed?.todos).toEqual([{ id: "2", text: "有效项", status: "pending" }]);
  });

  test("仅含 ANSI 控制序列的 activeForm 剥离后为空 → 不写入该字段", () => {
    const parsed = parseTodoDetails({
      todos: [{ id: 1, text: "任务", status: "in_progress", activeForm: "\u001b[1m\u001b[0m" }],
    });
    expect(parsed?.todos[0]).toEqual({ id: "1", text: "任务", status: "in_progress" });
  });

  test("非法项不计入 omittedTodos（只有上限后的有效项才计入）", () => {
    const valid = Array.from({ length: 102 }, (_, i) => ({
      id: i + 1,
      text: `t${i}`,
      status: "pending",
    }));
    const parsed = parseTodoDetails({
      todos: [
        ...valid.slice(0, 50),
        null,
        { id: 999 },
        { id: 998, text: "\u001b[31m\u001b[0m" },
        ...valid.slice(50),
      ],
    });
    expect(parsed?.todos.length).toBe(100);
    expect(parsed?.omittedTodos).toBe(2);
  });
});
