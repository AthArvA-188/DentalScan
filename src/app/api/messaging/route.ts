import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { DEMO_CLINIC_ID, DEMO_PATIENT_ID } from "@/lib/constants";

/**
 * Messaging API — patient ⇄ clinic.
 *
 * GET  /api/messaging?threadId=... | ?scanId=... | ?patientId=...
 *   -> Returns { thread, messages[] } ordered by createdAt asc.
 *      Threads are identified by threadId first, then scanId, then patientId.
 *
 * POST /api/messaging  body: { content, sender, threadId?, scanId?, patientId?, clinicId? }
 *   -> Persists a new Message. If no matching Thread exists, lazily creates
 *      one keyed on scanId (preferred) or patientId+clinicId. Returns
 *      { thread, message }.
 */

const ALLOWED_SENDERS = new Set(["patient", "dentist"]);

async function resolveThread(params: {
  threadId?: string;
  scanId?: string;
  patientId?: string;
  clinicId?: string;
}) {
  const { threadId, scanId, patientId, clinicId } = params;

  if (threadId) {
    return prisma.thread.findUnique({ where: { id: threadId } });
  }
  if (scanId) {
    return prisma.thread.findUnique({ where: { scanId } });
  }
  if (patientId) {
    return prisma.thread.findFirst({
      where: { patientId, ...(clinicId ? { clinicId } : {}) },
      orderBy: { updatedAt: "desc" },
    });
  }
  return null;
}

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const threadId = searchParams.get("threadId") ?? undefined;
    const scanId = searchParams.get("scanId") ?? undefined;
    const patientId = searchParams.get("patientId") ?? undefined;
    const clinicId = searchParams.get("clinicId") ?? undefined;

    if (!threadId && !scanId && !patientId) {
      return NextResponse.json(
        { error: "Provide one of `threadId`, `scanId`, or `patientId`" },
        { status: 400 }
      );
    }

    const thread = await resolveThread({ threadId, scanId, patientId, clinicId });
    if (!thread) {
      return NextResponse.json({ thread: null, messages: [] });
    }

    const messages = await prisma.message.findMany({
      where: { threadId: thread.id },
      orderBy: { createdAt: "asc" },
    });

    return NextResponse.json({ thread, messages });
  } catch (err) {
    console.error("[/api/messaging GET] failed:", err);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}

type PostBody = {
  content?: unknown;
  sender?: unknown;
  threadId?: unknown;
  scanId?: unknown;
  patientId?: unknown;
  clinicId?: unknown;
};

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as PostBody;

    const content = typeof body.content === "string" ? body.content.trim() : "";
    const sender = typeof body.sender === "string" ? body.sender : "";

    if (!content) {
      return NextResponse.json({ error: "`content` must not be empty" }, { status: 400 });
    }
    if (content.length > 2000) {
      return NextResponse.json({ error: "`content` too long (max 2000)" }, { status: 400 });
    }
    if (!ALLOWED_SENDERS.has(sender)) {
      return NextResponse.json(
        { error: "`sender` must be 'patient' or 'dentist'" },
        { status: 400 }
      );
    }

    const threadId = typeof body.threadId === "string" ? body.threadId : undefined;
    const scanId = typeof body.scanId === "string" ? body.scanId : undefined;
    const patientId =
      typeof body.patientId === "string" && body.patientId ? body.patientId : DEMO_PATIENT_ID;
    const clinicId =
      typeof body.clinicId === "string" && body.clinicId ? body.clinicId : DEMO_CLINIC_ID;

    // Find or lazily create the thread. Atomic inside a transaction so we
    // never write a Message without a valid Thread.
    const { thread, message } = await prisma.$transaction(async (tx) => {
      let existing = null;
      if (threadId) {
        existing = await tx.thread.findUnique({ where: { id: threadId } });
      } else if (scanId) {
        existing = await tx.thread.findUnique({ where: { scanId } });
      } else {
        existing = await tx.thread.findFirst({
          where: { patientId, clinicId, scanId: null },
          orderBy: { updatedAt: "desc" },
        });
      }

      const finalThread =
        existing ??
        (await tx.thread.create({
          data: {
            patientId,
            clinicId,
            ...(scanId ? { scanId } : {}),
          },
        }));

      const created = await tx.message.create({
        data: {
          threadId: finalThread.id,
          content,
          sender,
        },
      });

      // Bump the thread updatedAt so inbox sorting is fresh.
      await tx.thread.update({
        where: { id: finalThread.id },
        data: { updatedAt: new Date() },
      });

      return { thread: finalThread, message: created };
    });

    return NextResponse.json({ ok: true, thread, message }, { status: 201 });
  } catch (err) {
    console.error("[/api/messaging POST] failed:", err);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}

