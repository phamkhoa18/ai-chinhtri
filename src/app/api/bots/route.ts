import { NextRequest, NextResponse } from "next/server";
import { createBot, listBots, deleteBot } from "@/lib/bot-store";
import { clientIp, requireAuth } from "@/lib/auth";
import { audit } from "@/lib/audit";

export async function GET(request: NextRequest) {
  const auth = await requireAuth(request, ["admin"]);
  if (!auth.ok) return auth.response;
  try {
    const bots = await listBots();
    return NextResponse.json({ bots });
  } catch (error) {
    console.error("List bots error:", error);
    return NextResponse.json(
      { error: "Không thể tải danh sách bot" },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireAuth(request, ["admin"]);
  if (!auth.ok) return auth.response;
  try {
    const body = await request.json();

    if (!body.name || body.name.trim().length < 1) {
      return NextResponse.json(
        { error: "Vui lòng nhập tên bot" },
        { status: 400 }
      );
    }

    const bot = await createBot({
      name: body.name.trim(),
      greeting: body.greeting,
      system_prompt: body.system_prompt,
      theme_color: body.theme_color,
      position: body.position,
      avatar_url: body.avatar_url,
      allowed_domains: body.allowed_domains,
    });

    await audit({
      actor: auth.session.username,
      role: auth.session.role,
      action: "bot_create",
      target: bot.id,
      detail: { name: bot.name },
      ip: clientIp(request),
    });
    return NextResponse.json({ bot, message: `Đã tạo bot "${bot.name}"` });
  } catch (error) {
    console.error("Create bot error:", error);
    return NextResponse.json(
      { error: "Lỗi tạo bot: " + (error as Error).message },
      { status: 500 }
    );
  }
}

export async function DELETE(request: NextRequest) {
  const auth = await requireAuth(request, ["admin"]);
  if (!auth.ok) return auth.response;
  try {
    const { id } = await request.json();
    if (!id) {
      return NextResponse.json({ error: "Thiếu ID bot" }, { status: 400 });
    }
    await deleteBot(id);
    await audit({
      actor: auth.session.username,
      role: auth.session.role,
      action: "bot_delete",
      target: id,
      ip: clientIp(request),
    });
    return NextResponse.json({ message: "Đã xóa bot" });
  } catch (error) {
    console.error("Delete bot error:", error);
    return NextResponse.json(
      { error: "Không thể xóa bot" },
      { status: 500 }
    );
  }
}
