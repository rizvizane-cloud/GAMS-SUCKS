const chat = document.getElementById("chat");
const form = document.getElementById("form");
const input = document.getElementById("input");
const sendBtn = document.getElementById("send");

/** Append a chat bubble and return its element. */
function addMessage(text, who) {
  const msg = document.createElement("div");
  msg.className = `msg ${who}`;
  const bubble = document.createElement("div");
  bubble.className = "bubble";
  bubble.textContent = text;
  msg.appendChild(bubble);
  chat.appendChild(msg);
  scrollDown();
  return msg;
}

/** A "typing…" placeholder while the bot thinks. */
function addTyping() {
  const msg = document.createElement("div");
  msg.className = "msg bot";
  msg.innerHTML = `<div class="bubble dots"><span></span><span></span><span></span></div>`;
  chat.appendChild(msg);
  scrollDown();
  return msg;
}

/** Render the final answer: thought process + answer + source. */
function renderAnswer(container, data) {
  container.innerHTML = "";
  container.className = "msg bot";

  // Thought process (collapsible)
  if (data.steps && data.steps.length) {
    const think = document.createElement("details");
    think.className = "think";
    think.open = true;
    const summary = document.createElement("summary");
    summary.textContent = "Thought process";
    think.appendChild(summary);
    const ol = document.createElement("ol");
    data.steps.forEach((step) => {
      const li = document.createElement("li");
      li.textContent = step;
      ol.appendChild(li);
    });
    think.appendChild(ol);
    container.appendChild(think);
  }

  // Answer bubble
  const bubble = document.createElement("div");
  bubble.className = "bubble";
  bubble.textContent = data.answer || "No answer.";

  if (data.source) {
    const link = document.createElement("a");
    link.className = "source";
    link.href = data.source;
    link.target = "_blank";
    link.rel = "noopener";
    link.textContent = `📖 Source: ${data.title || "Wikipedia"}`;
    bubble.appendChild(document.createElement("br"));
    bubble.appendChild(link);
  }
  container.appendChild(bubble);
  scrollDown();
}

function scrollDown() {
  chat.scrollTop = chat.scrollHeight;
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const question = input.value.trim();
  if (!question) return;

  addMessage(question, "user");
  input.value = "";
  sendBtn.disabled = true;
  const typing = addTyping();

  try {
    const resp = await fetch("/api/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question }),
    });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || "Request failed");
    renderAnswer(typing, data);
  } catch (err) {
    typing.querySelector(".bubble").textContent =
      "⚠️ Something went wrong: " + err.message;
    typing.querySelector(".bubble").classList.remove("dots");
  } finally {
    sendBtn.disabled = false;
    input.focus();
  }
});
