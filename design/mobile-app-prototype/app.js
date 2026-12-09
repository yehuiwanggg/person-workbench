/* 原型共用交互：图标 sprite、toast、审批状态、跨页返回 */
(function () {
  "use strict";

  const ICONS = {
    search:
      '<circle cx="11" cy="11" r="7"></circle><path d="m16.5 16.5 4.5 4.5"></path>',
    monitor:
      '<rect x="2.5" y="4" width="19" height="12.5" rx="2"></rect><path d="M8 20h8M12 16.5V20"></path>',
    laptop:
      '<rect x="4" y="5" width="16" height="11" rx="1.5"></rect><path d="M2 19h20"></path>',
    "chevron-down": '<path d="m6 9 6 6 6-6"></path>',
    "chevron-up": '<path d="m6 15 6-6 6 6"></path>',
    "chevron-left": '<path d="m15 6-6 6 6 6"></path>',
    "chevron-right": '<path d="m9 6 6 6-6 6"></path>',
    "arrow-left": '<path d="M19 12H5m6 6-6-6 6-6"></path>',
    plus: '<path d="M12 5v14M5 12h14"></path>',
    x: '<path d="m6 6 12 12M18 6 6 18"></path>',
    more:
      '<circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none"></circle><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"></circle><circle cx="19" cy="12" r="1.4" fill="currentColor" stroke="none"></circle>',
    folder:
      '<path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"></path>',
    user:
      '<circle cx="12" cy="8" r="3.5"></circle><path d="M5 20c0-3.5 3-5.5 7-5.5s7 2 7 5.5"></path>',
    sliders:
      '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"></path><circle cx="16" cy="7" r="2"></circle><circle cx="8" cy="17" r="2"></circle>',
    palette:
      '<path d="M12 3a9 9 0 1 0 0 18h1.5a1.5 1.5 0 0 0 0-3H13a2 2 0 0 1 0-4h3a5 5 0 0 0 5-5c0-3.3-4-6-9-6z"></path><circle cx="7.5" cy="10" r="1"></circle><circle cx="10" cy="6.5" r="1"></circle><circle cx="14.5" cy="6.5" r="1"></circle>',
    info:
      '<circle cx="12" cy="12" r="9"></circle><path d="M12 11v5M12 7.5v.5"></path>',
    logout:
      '<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3"></path><path d="m10 16-4-4 4-4M6 12h9"></path>',
    terminal:
      '<rect x="3" y="4" width="18" height="16" rx="2"></rect><path d="m7 9 3 3-3 3M13 16h4"></path>',
    check: '<path d="m5 12 5 5 9-10"></path>',
    file: '<path d="M6 3h8l4 4v14H6z"></path><path d="M14 3v5h4"></path>',
    stop: '<rect x="7" y="7" width="10" height="10" rx="2"></rect>',
    "arrow-up": '<path d="M12 19V5m-6 6 6-6 6 6"></path>',
    message:
      '<path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5H5l-2 2v-9.5A8.5 8.5 0 0 1 11.5 4h1A8.5 8.5 0 0 1 21 12.5z"></path>',
    grid:
      '<rect x="4" y="4" width="6.5" height="6.5" rx="1.5"></rect><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5"></rect><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5"></rect><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5"></rect>',
    team:
      '<circle cx="9" cy="8" r="3"></circle><path d="M3.5 19c0-3 2.5-4.8 5.5-4.8s5.5 1.8 5.5 4.8"></path><path d="M16 5.5a3 3 0 0 1 0 5.8M17.5 14.5c1.8.5 3 2 3 4.5"></path>',
    git:
      '<circle cx="6.5" cy="6" r="2"></circle><circle cx="17.5" cy="6" r="2"></circle><circle cx="6.5" cy="18" r="2"></circle><path d="M6.5 8v8M8.5 6h6a3 3 0 0 1 3 3v3"></path>',
    alert:
      '<path d="M12 4 3 20h18L12 4z"></path><path d="M12 9v5M12 17v.5"></path>',
    signal:
      '<path d="M4 19v-3M9 19v-6M14 19v-9M19 19V5"></path>',
    wifi:
      '<path d="M4 9.5a12 12 0 0 1 16 0M7.5 13a7 7 0 0 1 9 0M10.8 16.3a2.3 2.3 0 0 1 2.4 0"></path>',
    battery:
      '<rect x="3" y="7" width="15" height="10" rx="2.5"></rect><path d="M20 10v4"></path><rect x="5" y="9" width="9" height="6" rx="1" fill="currentColor" stroke="none"></rect>',
  };

  function injectIcons() {
    const sprite = document.createElement("div");
    sprite.setAttribute("aria-hidden", "true");
    sprite.style.cssText = "position:absolute;width:0;height:0;overflow:hidden";
    sprite.innerHTML =
      '<svg xmlns="http://www.w3.org/2000/svg">' +
      Object.keys(ICONS)
        .map(function (name) {
          return '<symbol id="i-' + name + '" viewBox="0 0 24 24">' + ICONS[name] + "</symbol>";
        })
        .join("") +
      "</svg>";
    document.body.prepend(sprite);
  }

  let toastTimer = null;

  function showToast(message) {
    let toast = document.querySelector(".toast");
    if (!toast) {
      toast = document.createElement("div");
      toast.className = "toast";
      toast.setAttribute("role", "status");
      toast.setAttribute("aria-live", "polite");
      document.body.appendChild(toast);
    }
    toast.textContent = message;
    requestAnimationFrame(function () {
      toast.classList.add("show");
    });
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () {
      toast.classList.remove("show");
    }, 2000);
  }

  function bindToast() {
    document.addEventListener("click", function (event) {
      const trigger = event.target.closest("[data-toast]");
      if (!trigger) return;
      showToast(trigger.getAttribute("data-toast"));
    });
  }

  function bindApprovals() {
    document.addEventListener("click", function (event) {
      const button = event.target.closest("[data-approve]");
      if (!button) return;
      const card =
        button.closest("[data-approval-card]") || button.closest(".approval");
      if (!card || card.dataset.resolved === "true") return;

      const decision = button.getAttribute("data-approve");
      const labels = {
        allow: "已允许一次",
        always: "已始终允许",
        reject: "已拒绝",
      };
      const label = labels[decision] || "已处理";
      card.dataset.resolved = "true";

      const actions = card.querySelector(".approval-actions");
      const resolved = card.querySelector(".approval-resolved");
      const status = card.querySelector("[data-approval-status]");
      if (actions) actions.hidden = true;
      if (status) status.textContent = label;
      if (resolved) {
        resolved.hidden = false;
        resolved.textContent = label + " · 14:04";
      }

      const badge = card.querySelector(".badge-warn");
      if (badge) {
        badge.className = "badge badge-ok";
        badge.textContent = decision === "reject" ? "已拒绝" : "已允许";
      }

      showToast(label);
    });
  }

  // DSH 问题卡：单选、自由输入、跳过和翻页都在卡内完成。
  function bindDshQuestion() {
    const card = document.querySelector(".dsh-qcard");
    if (!card) return;

    const options = Array.from(card.querySelectorAll("[data-q-option]"));
    const custom = card.querySelector("[data-q-custom]");
    const next = card.querySelector("[data-q-next]");
    const skip = card.querySelector("[data-q-skip]");
    let selected = options.find(function (item) {
      return item.classList.contains("is-selected");
    });

    function refresh() {
      const hasCustom = custom && custom.value.trim().length > 0;
      if (next) next.disabled = !selected && !hasCustom;
    }

    options.forEach(function (option) {
      option.addEventListener("click", function () {
        options.forEach(function (item) {
          const active = item === option;
          item.classList.toggle("is-selected", active);
          item.setAttribute("aria-checked", String(active));
        });
        if (custom) custom.value = "";
        selected = option;
        refresh();
      });
    });

    if (custom) {
      custom.addEventListener("input", function () {
        if (custom.value.trim()) {
          options.forEach(function (item) {
            item.classList.remove("is-selected");
            item.setAttribute("aria-checked", "false");
          });
          selected = null;
        }
        refresh();
      });
    }

    if (next) {
      next.addEventListener("click", function () {
        if (next.disabled) return;
        next.disabled = true;
        next.textContent = "已发送";
        showToast("回答已发送");
        window.setTimeout(function () {
          window.location.href = "session.html";
        }, 900);
      });
    }

    if (skip) {
      skip.addEventListener("click", function () {
        showToast("已跳过这题");
      });
    }

    card.querySelectorAll("[data-q-minimize]").forEach(function (button) {
      button.addEventListener("click", function () {
        showToast("已收起问题卡片");
      });
    });
    card.querySelectorAll("[data-q-close]").forEach(function (button) {
      button.addEventListener("click", function () {
        showToast("已放弃整组问题");
      });
    });
    card.querySelectorAll("[data-q-pager-next]").forEach(function (button) {
      button.addEventListener("click", function () {
        showToast("第 2 题（原型只做 1 题）");
      });
    });

    refresh();
  }

  function bindDshComposer() {
    document.addEventListener("submit", function (event) {
      if (!event.target.matches("[data-dsh-composer]")) return;
      event.preventDefault();
      const input = event.target.querySelector("input");
      if (input) input.value = "";
      showToast("消息已发送");
    });
  }

  function bindToolToggles() {
    document.addEventListener("click", function (event) {
      const button = event.target.closest("[data-tool-toggle]");
      if (!button) return;
      const tool = button.closest("[data-tool]");
      if (!tool) return;
      const open = tool.classList.toggle("is-open");
      button.setAttribute("aria-expanded", String(open));
    });
  }

  function bindRunStop() {
    const button = document.querySelector("[data-stop-run]");
    if (!button) return;

    button.addEventListener("click", function () {
      if (button.disabled) return;

      const status = document.querySelector("[data-run-status]");
      const text = document.querySelector("[data-run-text]");
      const tool = document.querySelector("[data-tool]");
      if (status) status.dataset.stopped = "true";
      if (text) text.textContent = "已停止";

      if (tool) {
        tool.classList.remove("is-open");
        const toggle = tool.querySelector("[data-tool-toggle]");
        if (toggle) toggle.setAttribute("aria-expanded", "false");
        const running = tool.querySelector(".dsh-tool-status.is-running");
        if (running) {
          running.classList.remove("is-running");
          running.textContent = "已停止";
        }
      }

      const input = document.querySelector("[data-dsh-composer] input");
      if (input) {
        input.placeholder = "继续输入…";
        input.focus();
      }
      button.disabled = true;
      button.setAttribute("aria-label", "已停止");
      showToast("已停止运行");
    });
  }

  function bindBackLinks() {
    const params = new URLSearchParams(window.location.search);
    const from = params.get("from");
    if (!from) return;

    const back = document.querySelector("[data-back]");
    if (!back) return;

    const targets = {
      session: "session.html",
      "run-settings": "run-settings.html",
      sessions: "sessions.html",
    };
    if (targets[from]) back.setAttribute("href", targets[from]);
  }

  function bindForms() {
    document.addEventListener("submit", function (event) {
      if (!event.target.matches(".composer")) return;
      event.preventDefault();
      showToast("消息已发送");
    });
  }

  function bindQuestion() {
    const form = document.querySelector("[data-question-form]");
    if (!form) return;

    const submit = document.querySelector("[data-question-submit]");
    const customInput = form.querySelector("[data-custom-input]");
    const radios = Array.from(form.querySelectorAll('input[name="swipe"]'));

    function selected() {
      return form.querySelector('input[name="swipe"]:checked');
    }

    function refresh() {
      const choice = selected();
      const isCustom = choice && choice.value === "custom";
      if (customInput) customInput.hidden = !isCustom;
      submit.disabled =
        !choice || (isCustom && !customInput.value.trim());
    }

    radios.forEach(function (radio) {
      radio.addEventListener("change", refresh);
    });
    if (customInput) customInput.addEventListener("input", refresh);

    form.addEventListener("submit", function (event) {
      event.preventDefault();
      const choice = selected();
      if (!choice) return;
      if (choice.value === "custom" && !customInput.value.trim()) {
        customInput.focus();
        showToast("补充你的处理方式");
        return;
      }

      submit.disabled = true;
      submit.textContent = "已提交";
      showToast("回答已提交");
      window.setTimeout(function () {
        window.location.href = "session.html";
      }, 800);
    });

    refresh();
  }

  function scrollChatToLatest() {
    const chat =
      document.querySelector(".dsh-chat-scroll") ||
      document.querySelector(".chat-scroll");
    if (chat) chat.scrollTop = chat.scrollHeight;
  }

  injectIcons();
  bindToast();
  bindApprovals();
  bindToolToggles();
  bindRunStop();
  bindBackLinks();
  bindForms();
  bindQuestion();
  bindDshQuestion();
  bindDshComposer();
  scrollChatToLatest();
})();