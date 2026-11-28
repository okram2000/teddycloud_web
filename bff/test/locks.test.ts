/**
 * The lock is the only safeguard against two concurrent read-modify-write
 * cycles on the same file (ADR 0001, guardrail 5), so it is tested thoroughly.
 */

import { describe, expect, test } from "bun:test";
import { withLock, activeLockCount } from "../src/lib/locks.ts";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("withLock", () => {
    test("serializes access to the same key", async () => {
        const events: string[] = [];

        const task = (name: string, delay: number) =>
            withLock("file-a", async () => {
                events.push(`${name}:start`);
                await sleep(delay);
                events.push(`${name}:end`);
            });

        await Promise.all([task("first", 30), task("second", 5)]);

        // Without the lock the order would be first:start, second:start, second:end, first:end.
        expect(events).toEqual(["first:start", "first:end", "second:start", "second:end"]);
    });

    test("lets different keys run in parallel", async () => {
        const events: string[] = [];

        await Promise.all([
            withLock("file-a", async () => {
                events.push("a:start");
                await sleep(20);
                events.push("a:end");
            }),
            withLock("file-b", async () => {
                events.push("b:start");
                await sleep(5);
                events.push("b:end");
            }),
        ]);

        expect(events).toEqual(["a:start", "b:start", "b:end", "a:end"]);
    });

    test("releases the lock even if the section throws", async () => {
        await expect(
            withLock("file-c", async () => {
                throw new Error("broken");
            })
        ).rejects.toThrow("broken");

        // The next access must not hang.
        const result = await withLock("file-c", async () => "works again");
        expect(result).toBe("works again");
    });

    test("cleans up the lock table when nobody is waiting anymore", async () => {
        const before = activeLockCount();
        await withLock("file-d", async () => sleep(1));
        expect(activeLockCount()).toBe(before);
    });

    test("keeps the order even with many waiters", async () => {
        const order: number[] = [];
        await Promise.all(
            Array.from({ length: 25 }, (_, index) =>
                withLock("file-e", async () => {
                    order.push(index);
                    await sleep(1);
                })
            )
        );
        expect(order).toEqual(Array.from({ length: 25 }, (_, index) => index));
    });
});
