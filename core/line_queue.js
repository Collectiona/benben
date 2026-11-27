"use strict";
const readline = require("node:readline");

// Đọc stdin theo dòng nhưng KHÔNG làm rơi dòng nào, kể cả khi core đang bận
// (ví dụ @@CANCEL@@ hoặc yêu cầu kế tiếp đến trong lúc chờ LM Studio).
// Các dòng điều khiển được xử lý ngay qua onControl; các dòng còn lại xếp hàng.
class LineQueue {
  constructor(input, { onControl } = {}) {
    this.items = [];
    this.waiters = [];
    this.closed = false;
    this.rl = readline.createInterface({ input, terminal: false, crlfDelay: Infinity });
    this.rl.on("line", (line) => {
      if (onControl && onControl(line)) return;
      const waiter = this.waiters.shift();
      if (waiter) waiter(line);
      else this.items.push(line);
    });
    this.rl.on("close", () => {
      this.closed = true;
      while (this.waiters.length) this.waiters.shift()(null);
    });
  }

  next() {
    if (this.items.length) return Promise.resolve(this.items.shift());
    if (this.closed) return Promise.resolve(null);
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  close() {
    this.rl.close();
  }
}

module.exports = { LineQueue };
