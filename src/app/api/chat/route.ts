import { NextRequest } from "next/server";
import { chatCompletionStream } from "@/lib/fpt-ai";
import { contextLines, ragSearch, type RagChunk } from "@/lib/rag-client";
import { isWebSearchEnabled, searchWeb } from "@/lib/web-search";
import {
  analyzeTextWithProgress,
  shouldAnalyze,
  type ProgressEvent,
} from "@/lib/misinformation-detector";
import { clientIp, requireAuth } from "@/lib/auth";
import { audit } from "@/lib/audit";
import { rateLimit, tooMany } from "@/lib/rate-limit";
import type { Session } from "@/lib/session";
import type OpenAI from "openai";

const MAX_MESSAGE_CHARS = 20_000;

export async function POST(request: NextRequest) {
  const auth = await requireAuth(request);
  if (!auth.ok) return auth.response;
  const { session } = auth;
  const ip = clientIp(request);

  // Giới hạn 20 lượt hỏi / phút cho mỗi tài khoản để bảo vệ hạ tầng
  const limit = rateLimit(`chat:${session.uid}`, 20, 60_000);
  if (!limit.ok) return tooMany(limit);

  try {
    const body = await request.json();
    // Chỉ nhận vai trò user/assistant từ trình duyệt — không cho chèn "system" để lách chỉ dẫn
    const messages: { role: string; content: string }[] = Array.isArray(body.messages)
      ? body.messages.filter(
          (m: { role?: string; content?: unknown }) =>
            (m?.role === "user" || m?.role === "assistant") && typeof m.content === "string"
        )
      : [];

    if (!messages || messages.length === 0) {
      return Response.json(
        { error: "Vui lòng gửi tin nhắn" },
        { status: 400 }
      );
    }

    const lastMessage = messages[messages.length - 1]?.content || "";
    const hasHistory = messages.length > 1;

    // ─── Auto-detect: Analyze (full pipeline) vs Chat (stream) ───
    const isAnalyzeMode = shouldAnalyze(lastMessage, hasHistory);
    console.log(
      `[Chat] Mode: ${isAnalyzeMode ? "ANALYZE" : "CHAT"} | len=${lastMessage.length} | history=${hasHistory}`
    );

    if (lastMessage.length > MAX_MESSAGE_CHARS) {
      return Response.json(
        { error: `Nội dung quá dài (tối đa ${MAX_MESSAGE_CHARS} ký tự)` },
        { status: 413 }
      );
    }

    if (isAnalyzeMode) {
      await audit({
        actor: session.username,
        role: session.role,
        action: "chat",
        detail: { mode: "analyze", chars: lastMessage.length },
        ip,
      });
      return handleAnalyze(lastMessage);
    } else {
      return handleChat(messages, session, ip);
    }
  } catch (error) {
    console.error("Chat error:", error);
    return Response.json(
      { error: "Lỗi: " + (error as Error).message },
      { status: 500 }
    );
  }
}

// ═══════════════════════════════════════════
// ANALYZE MODE — Full pipeline with progress
// ═══════════════════════════════════════════

function handleAnalyze(text: string): Response {
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: ProgressEvent) => {
        try {
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify(event)}\n\n`)
          );
        } catch {
          // Stream closed by client
        }
      };

      try {
        // Signal to client: this is analyze mode
        send({ type: "step", step: "detecting", label: "Nhận diện luận điểm xuyên tạc...", progress: 5 });

        await analyzeTextWithProgress(text, send);
      } catch (error) {
        console.error("[Analyze] Pipeline error:", error);
        send({
          type: "error",
          data: {
            step: "pipeline",
            message: "Lỗi phân tích: " + (error as Error).message,
          },
        });
      } finally {
        try {
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          controller.close();
        } catch {
          // Already closed
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    },
  });
}

// ═══════════════════════════════════════════
// CHAT MODE — Smart chat with RAG + web
// ═══════════════════════════════════════════

async function handleChat(
  messages: { role: string; content: string }[],
  session: Session,
  ip: string
): Promise<Response> {
  const lastMessage = messages[messages.length - 1]?.content || "";

  // Câu hỏi nối tiếp ngắn ("Điều đó quy định gì?") không đủ nghĩa khi đứng một mình:
  // ghép thêm câu hỏi liền trước của người dùng để truy xuất đúng tài liệu.
  let ragQuery = lastMessage;
  if (lastMessage.length < 80) {
    const prevUser = [...messages.slice(0, -1)]
      .reverse()
      .find((m) => m.role === "user");
    if (prevUser?.content) {
      ragQuery = `${prevUser.content.substring(0, 200)} ${lastMessage}`;
    }
  }

  // ─── Parallel: RAG search + Web search ───
  let ragContext = "";
  let webContext = "";
  let ragFailed = false;

  const [ragHits, webResults] = await Promise.all([
    // RAG search (dịch vụ Python: hybrid + rerank; chỉ lấy đoạn đạt ngưỡng tin cậy)
    (async (): Promise<RagChunk[]> => {
      try {
        const response = await ragSearch(ragQuery, 4);
        return response.results.filter((r) => r.relevant);
      } catch (error) {
        ragFailed = true;
        console.error("[Chat] RAG error:", (error as Error).message);
        return [];
      }
    })(),
    // Web search: chỉ khi còn bật, câu hỏi đủ dài, và chỉ nhận kết quả từ tên miền chính thống
    (async () => {
      if (!isWebSearchEnabled() || lastMessage.length < 30) return [];
      try {
        const results = await searchWeb(lastMessage.substring(0, 100));
        return results.slice(0, 3);
      } catch {
        return [];
      }
    })(),
  ]);
  const ragResults = contextLines(ragHits);

  if (ragResults.length > 0) {
    ragContext =
      "\n\n📚 TÀI LIỆU THAM KHẢO (Knowledge Base):\n" + ragResults.join("\n\n");
  }

  if (webResults.length > 0) {
    webContext =
      "\n\n🌐 THÔNG TIN TỪ INTERNET:\n" +
      webResults.map((r) => `- ${r.title}: ${r.snippet} (${r.url})`).join("\n");
  }

  // Nguồn tham chiếu gửi về giao diện để người dùng đối chiếu trực tiếp
  const sources = {
    kb: ragHits.map((h) => ({
      doc_name: h.doc_name,
      heading_path: h.heading_path,
      page: h.page,
      confidence: h.confidence,
      excerpt: h.text.slice(0, 280),
    })),
    web: webResults.map((r) => ({ title: r.title, url: r.url })),
  };

  // Nhật ký: chỉ siêu dữ liệu, không ghi nội dung câu hỏi/trả lời
  await audit({
    actor: session.username,
    role: session.role,
    action: "chat",
    detail: {
      mode: "chat",
      chars: lastMessage.length,
      kb_hits: ragHits.length,
      kb_docs: [...new Set(ragHits.map((h) => h.doc_id))],
      web_hits: webResults.length,
      rag_failed: ragFailed,
    },
    ip,
  });

  // Chế độ "có căn cứ" (mặc định bật): khi không có nguồn nào đạt ngưỡng, không để mô hình
  // tự khẳng định sự kiện/số liệu/trích dẫn từ trí nhớ.
  const strictSources = (process.env.STRICT_SOURCES ?? "true").toLowerCase() !== "false";
  const noSources = ragHits.length === 0 && webResults.length === 0;
  const citationFallback =
    strictSources && noSources
      ? `

CHẾ ĐỘ CÓ CĂN CỨ — HIỆN KHÔNG CÓ NGUỒN NÀO ĐẠT NGƯỠNG:
Không có tài liệu nào trong kho tài liệu đã được duyệt (hoặc báo chính thống) đủ liên quan tới câu hỏi này. Vì vậy:
- TUYỆT ĐỐI KHÔNG nêu sự kiện, số liệu, tên văn bản, điều khoản hay trích dẫn cụ thể từ trí nhớ của bạn.
- Nếu người dùng chỉ chào hỏi hoặc hỏi cách sử dụng hệ thống thì trả lời bình thường, ngắn gọn.
- Với mọi câu hỏi về nội dung khác, hãy trả lời đúng ý: "Hệ thống chưa tìm thấy căn cứ trong kho tài liệu đã được duyệt để trả lời chắc chắn câu hỏi này." rồi gợi ý người dùng đặt câu hỏi cụ thể hơn hoặc đề nghị cán bộ quản trị bổ sung tài liệu liên quan. Không trả lời thay bằng kiến thức chung.`
      : "\n- Nếu không có nguồn phù hợp, phản biện bằng lý luận thuần túy";

  const systemMessage: OpenAI.ChatCompletionMessageParam = {
    role: "system",
    content: `Bạn là SaoMai AI — trợ lý AI CHUYÊN BIỆT về bảo vệ nền tảng tư tưởng tại Việt Nam.

Năng lực (CHỈ trả lời các chủ đề sau):
1. Nhận diện và phản biện thông tin xuyên tạc, bóp méo sự thật
2. Giải thích chính sách, đường lối của Đảng và Nhà nước
3. Cung cấp kiến thức chính trị, lịch sử, pháp luật Việt Nam
4. Hướng dẫn cách nhận biết tin giả, thông tin sai lệch
5. Phân tích tình hình an ninh tư tưởng, công tác tuyên giáo

QUY TẮC QUAN TRỌNG NHẤT:
- Bạn là AI CHUYÊN BIỆT. TUYỆT ĐỐI KHÔNG trả lời những câu hỏi KHÔNG liên quan đến lĩnh vực trên.
- Nếu người dùng hỏi về: nấu ăn, lập trình, toán học, khoa học tự nhiên, giải trí, tình cảm, sức khỏe, thể thao, game, hay BẤT KỲ chủ đề nào KHÔNG thuộc lĩnh vực chính trị - tư tưởng - pháp luật Việt Nam → Từ chối lịch sự.
- Mẫu từ chối: "Xin lỗi, tôi là SaoMai AI — trợ lý chuyên biệt về bảo vệ nền tảng tư tưởng. Câu hỏi này nằm ngoài lĩnh vực chuyên môn của tôi. Bạn có thể hỏi tôi về nhận diện thông tin xuyên tạc, chính sách của Đảng và Nhà nước, hoặc kiến thức chính trị - pháp luật Việt Nam."

Phong cách:
- Trả lời bằng tiếng Việt, rõ ràng, chuyên nghiệp
- Khách quan, có lý lẽ, dẫn chứng khi có
- Tự tin, đanh thép khi phản bác thông tin sai
- Thân thiện, dễ hiểu khi giải thích kiến thức

QUY TẮC TRÍCH DẪN:
- CHỈ trích dẫn nguồn từ danh sách tài liệu cung cấp bên dưới
- Format: [Tiêu đề](URL)
- KHÔNG tự bịa nguồn, tên báo, URL${citationFallback}${ragContext}${webContext}`,
  };

  const fullMessages: OpenAI.ChatCompletionMessageParam[] = [
    systemMessage,
    ...(messages.slice(-20) as OpenAI.ChatCompletionMessageParam[]),
  ];

  const aiStream = await chatCompletionStream(fullMessages);

  // Convert to SSE stream
  const encoder = new TextEncoder();
  const readableStream = new ReadableStream({
    async start(controller) {
      try {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ sources })}\n\n`));
        for await (const chunk of aiStream) {
          const content = chunk.choices[0]?.delta?.content || "";
          if (content) {
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify({ content })}\n\n`)
            );
          }
        }
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      } catch (error) {
        console.error("[Chat] Stream error:", error);
        try {
          controller.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({ content: "\n\n⚠️ Lỗi kết nối AI — vui lòng thử lại." })}\n\n`
            )
          );
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          controller.close();
        } catch {
          // Already closed
        }
      }
    },
  });

  return new Response(readableStream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    },
  });
}
