import path from 'path';
import { fileURLToPath } from 'url';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { AuthConstants } from '@review-system/shared';
import { createDatabase, closeDatabase, type AppDatabase } from '../src/db/index.js';
import { sessions, users } from '../src/drizzle/schema.js';
import { recordAdminAuditLog } from '../src/utils/audit.js';
import { hashPassword } from '../src/utils/crypto.js';

const BootstrapOperatorInputSchema = z.object({
  email: z.string().trim().toLowerCase().email('OPERATOR_EMAIL must be a valid email address'),
  password: z
    .string()
    .min(
      AuthConstants.MIN_OPERATOR_PASSWORD_LENGTH,
      `OPERATOR_PASSWORD must be at least ${AuthConstants.MIN_OPERATOR_PASSWORD_LENGTH} characters long`
    )
    .max(128, 'OPERATOR_PASSWORD must not exceed 128 characters')
    .refine((val) => val.trim().length >= AuthConstants.MIN_OPERATOR_PASSWORD_LENGTH, {
      message: 'OPERATOR_PASSWORD cannot rely on leading/trailing whitespace',
    }),
  fullName: z
    .string()
    .trim()
    .min(2, 'OPERATOR_NAME must be at least 2 characters')
    .max(100, 'OPERATOR_NAME must not exceed 100 characters')
    .default('Platform Operator'),
  rotatePassword: z.boolean().optional().default(false),
  replaceExisting: z.boolean().optional().default(false),
});

export interface BootstrapOperatorInput {
  email: string;
  password: string;
  fullName?: string;
  rotatePassword?: boolean;
  replaceExisting?: boolean;
}

export interface BootstrapOperatorResult {
  action: 'created' | 'promoted' | 'updated' | 'unchanged';
  user: {
    id: string;
    email: string;
    fullName: string;
    isPlatformAdmin: boolean;
    isActive: boolean;
  };
}

/**
 * Idempotently creates or activates a platform operator account in `users`.
 * Never logs or returns secrets/passwords.
 */
export async function bootstrapOperator(
  db: AppDatabase,
  rawInput: BootstrapOperatorInput
): Promise<BootstrapOperatorResult> {
  const parsed = BootstrapOperatorInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]?.message || 'Invalid operator bootstrap parameters';
    throw new Error(firstIssue);
  }

  const { email, password, fullName, rotatePassword, replaceExisting } = parsed.data;

  return await db.transaction(async (tx) => {
    const activeAdmins = await tx
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(and(eq(users.isPlatformAdmin, true), eq(users.isActive, true)));

    const otherActiveAdmins = activeAdmins.filter((a) => a.email !== email);
    if (otherActiveAdmins.length > 0 && !replaceExisting) {
      throw new Error(
        `Active platform administrator "${otherActiveAdmins[0]!.email}" already exists. Refusing to create or promote additional privileged account "${email}" without explicit replaceExisting=true.`
      );
    }

    if (otherActiveAdmins.length > 0 && replaceExisting) {
      for (const prev of otherActiveAdmins) {
        await tx
          .update(users)
          .set({ isPlatformAdmin: false, isActive: false, updatedAt: new Date() })
          .where(eq(users.id, prev.id));
        await tx.delete(sessions).where(eq(sessions.userId, prev.id));
        await recordAdminAuditLog(tx, {
          actorUserId: prev.id,
          actorEmail: email,
          action: 'operator.replaced',
          targetEntityType: 'user',
          targetEntityId: prev.id,
          metadata: { previousEmail: prev.email, newEmail: email },
        });
      }
    }

    const [existing] = await tx
      .select()
      .from(users)
      .where(eq(users.email, email))
      .limit(1);

    if (!existing) {
      const passwordHash = await hashPassword(password);
      const [created] = await tx
        .insert(users)
        .values({
          email,
          passwordHash,
          fullName,
          isPlatformAdmin: true,
          isActive: true,
        })
        .returning({
          id: users.id,
          email: users.email,
          fullName: users.fullName,
          isPlatformAdmin: users.isPlatformAdmin,
          isActive: users.isActive,
        });

      await recordAdminAuditLog(tx, {
        actorUserId: created!.id,
        actorEmail: created!.email,
        action: 'operator.bootstrapped',
        targetEntityType: 'user',
        targetEntityId: created!.id,
        metadata: { mode: 'created' },
      });

      return {
        action: 'created',
        user: created!,
      };
    }

    const needsPromotion = !existing.isPlatformAdmin || !existing.isActive;
    if (!needsPromotion && !rotatePassword) {
      return {
        action: 'unchanged',
        user: {
          id: existing.id,
          email: existing.email,
          fullName: existing.fullName,
          isPlatformAdmin: existing.isPlatformAdmin,
          isActive: existing.isActive,
        },
      };
    }

    const shouldRotateHash = rotatePassword || !existing.isPlatformAdmin;
    const nextPasswordHash = shouldRotateHash ? await hashPassword(password) : existing.passwordHash;
    const mode = !existing.isPlatformAdmin ? 'promoted' : 'updated';

    const [updated] = await tx
      .update(users)
      .set({
        fullName: rawInput.fullName ? fullName : existing.fullName,
        passwordHash: nextPasswordHash,
        isPlatformAdmin: true,
        isActive: true,
        updatedAt: new Date(),
      })
      .where(eq(users.id, existing.id))
      .returning({
        id: users.id,
        email: users.email,
        fullName: users.fullName,
        isPlatformAdmin: users.isPlatformAdmin,
        isActive: users.isActive,
      });

    // Clear existing sessions whenever privileges or credentials change
    await tx.delete(sessions).where(eq(sessions.userId, existing.id));

    await recordAdminAuditLog(tx, {
      actorUserId: updated!.id,
      actorEmail: updated!.email,
      action: 'operator.bootstrapped',
      targetEntityType: 'user',
      targetEntityId: updated!.id,
      metadata: {
        mode,
        passwordRotated: shouldRotateHash,
      },
    });

    return {
      action: mode,
      user: updated!,
    };
  });
}

async function runCli() {
  const email = process.env.OPERATOR_EMAIL;
  const password = process.env.OPERATOR_PASSWORD;
  const fullName = process.env.OPERATOR_NAME?.trim() || undefined;
  const rotatePassword = process.env.OPERATOR_ROTATE_PASSWORD === 'true';
  const replaceExisting = process.env.OPERATOR_REPLACE_EXISTING === 'true';

  if (!email || !password) {
    throw new Error('OPERATOR_EMAIL and OPERATOR_PASSWORD environment variables are required.');
  }

  const db = createDatabase();
  try {
    const result = await bootstrapOperator(db, {
      email,
      password,
      fullName,
      rotatePassword,
      replaceExisting,
    });
    console.log(
      `Operator bootstrap completed (${result.action}): id=${result.user.id}, email=${result.user.email}, active=${result.user.isActive}`
    );
  } finally {
    await closeDatabase();
  }
}

const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  runCli()
    .then(() => {
      process.exit(0);
    })
    .catch((err) => {
      const msg = err instanceof Error ? err.message : 'Unknown bootstrap error';
      console.error(`Operator bootstrap failed: ${msg}`);
      process.exit(1);
    });
}
