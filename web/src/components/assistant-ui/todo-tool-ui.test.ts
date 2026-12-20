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
});
