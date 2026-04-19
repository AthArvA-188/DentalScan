import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { DEMO_CLINIC_ID } from "@/lib/constants";

/**
 * Notification API.
 *
 * POST  /api/notify           body: { scanId, status, userId?, title?, message? }
 *     -> When `status === "completed"` insert a Notification row for the
 *        recipient (defaults to the demo clinic). Idempotent on (scanId, type)
 *        so multiple retries from the client do not spam the inbox.
 *
 * GET   /api/notify?userId=...&unreadOnly=true
 *     -> List notifications, newest first.
 *
 * PATCH /api/notify            body: { id, read } OR { markAllReadFor: userId }
 *     -> Toggle a single notification, or mark every unread notification for a
 *        user as read in one call.
 */

type PostBody = {
  scanId?: unknown;
  status?: unknown;
  userId?: unknown;
  title?: unknown;
  message?: unknown;
};

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as PostBody;
    const { scanId, status, userId, title, message } = body;

    if (typeof status !== "string") {
      return NextResponse.json({ error: "`status` is required" }, { status: 400 });
    }

    // Only completed scans create a notification today. Other statuses are
    // acknowledged but produce no side effect (future: failed/in-review/etc).
    if (status !== "completed") {
      return NextResponse.json({ ok: true, created: false });
    }

    if (typeof scanId !== "string" || !scanId) {
      return NextResponse.json({ error: "`scanId` is required" }, { status: 400 });
    }

    // Resolve recipient: explicit userId wins, otherwise the scan's clinicId,
    // otherwise the demo clinic.
    let recipient =
      typeof userId === "string" && userId.trim() ? userId.trim() : undefined;
    const scan = await prisma.scan.findUnique({ where: { id: scanId } });
    if (!scan) {
      return NextResponse.json({ error: "Scan not found" }, { status: 404 });
    }
    if (!recipient) recipient = scan.clinicId || DEMO_CLINIC_ID;

    // Idempotency: if a scan_completed notification already exists for this
    // scan, return it instead of creating a duplicate.
    const existing = await prisma.notification.findFirst({
      where: { scanId, type: "scan_completed" },
    });
    if (existing) {
      return NextResponse.json({ ok: true, created: false, notification: existing });
    }

    const notification = await prisma.notification.create({
      data: {
        userId: recipient,
        type: "scan_completed",
        title: typeof title === "string" && title ? title : "New scan ready for review",
        message:
          typeof message === "string" && message
            ? message
            : `Scan ${scanId} is ready for clinician review.`,
        scanId,
      },
    });

    return NextResponse.json({ ok: true, created: true, notification }, { status: 201 });
  } catch (err) {
    console.error("[/api/notify POST] failed:", err);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const userId = searchParams.get("userId") ?? DEMO_CLINIC_ID;
    const unreadOnly = searchParams.get("unreadOnly") === "true";
    const limit = Math.min(Number(searchParams.get("limit") ?? 50) || 50, 100);

    const notifications = await prisma.notification.findMany({
      where: { userId, ...(unreadOnly ? { read: false } : {}) },
      orderBy: { createdAt: "desc" },
      take: limit,
    });

    const unreadCount = await prisma.notification.count({
      where: { userId, read: false },
    });

    return NextResponse.json({ notifications, unreadCount });
  } catch (err) {
    console.error("[/api/notify GET] failed:", err);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}

type PatchBody = {
  id?: unknown;
  read?: unknown;
  markAllReadFor?: unknown;
};

export async function PATCH(req: Request) {
  try {
    const body = (await req.json()) as PatchBody;

    if (typeof body.markAllReadFor === "string" && body.markAllReadFor) {
      const result = await prisma.notification.updateMany({
        where: { userId: body.markAllReadFor, read: false },
        data: { read: true },
      });
      return NextResponse.json({ ok: true, updated: result.count });
    }

    if (typeof body.id !== "string" || !body.id) {
      return NextResponse.json({ error: "`id` is required" }, { status: 400 });
    }
    const read = typeof body.read === "boolean" ? body.read : true;

    const notification = await prisma.notification.update({
      where: { id: body.id },
      data: { read },
    });
    return NextResponse.json({ ok: true, notification });
  } catch (err) {
    console.error("[/api/notify PATCH] failed:", err);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}

