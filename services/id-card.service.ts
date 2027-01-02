import type { AuthenticatedActor } from '../middleware/auth.middleware';
import { ClassBatchModel } from '../models/academic.model';
import { StudentIdCardModel } from '../models/id-card.model';
import { InstituteModel } from '../models/institute.model';
import { UserModel } from '../models/user.model';
import { AppError } from '../utils/app-error';
import { generateOpaqueIdToken } from '../utils/crypto';
import { recordAuditLog } from './audit.service';
import type { RequestTraceContext } from './auth.service';

async function assertCanAccessStudentCardOrVerify(
  actor: AuthenticatedActor,
  student: {
    readonly _id: unknown;
    readonly instituteId: string;
    readonly classId?: string | null;
  },
): Promise<void> {
  if (student.instituteId !== actor.instituteId) {
    throw AppError.forbidden('Cross-institute student access is forbidden.');
  }

  const targetStudentId = String(student._id);
  if (actor.role === 'admin') return;

  if (actor.role === 'student') {
    if (actor.userId !== targetStudentId) {
      throw AppError.forbidden('Students can only access or verify their own ID card.');
    }
    return;
  }

  if (actor.role === 'parent') {
    const parent = await UserModel.findById(actor.userId)
      .select('linkedStudentIds')
      .lean();
    if (!parent?.linkedStudentIds.includes(targetStudentId)) {
      throw AppError.forbidden('Parents can only access ID cards of linked children.');
    }
    return;
  }

  if (actor.role === 'teacher') {
    const teacher = await UserModel.findById(actor.userId)
      .select('assignedClassIds')
      .lean();
    if (!student.classId || !teacher?.assignedClassIds.includes(student.classId)) {
      throw AppError.forbidden(
        'Teachers can only access or verify ID cards for students in assigned classes.',
      );
    }
  }
}

async function resolveLinkedParentFallback(
  instituteId: string,
  studentId: string,
): Promise<{
  readonly fatherName?: string;
  readonly motherName?: string;
  readonly address?: string;
} | null> {
  const maybeParent = await UserModel.findOne({
    instituteId,
    role: 'parent',
    linkedStudentIds: studentId,
  })
    .select('role fullName fatherName motherName address')
    .lean();

  if (!maybeParent || maybeParent.role !== 'parent') {
    return null;
  }

  return {
    fatherName: maybeParent.fatherName ?? maybeParent.fullName,
    motherName: maybeParent.motherName,
    address: maybeParent.address,
  };
}

export async function issueStudentIdCard(
  actor: AuthenticatedActor,
  studentId: string,
  reason = 'Student ID card issued',
  trace?: RequestTraceContext,
) {
  if (actor.role !== 'admin') {
    throw AppError.forbidden('Only administrators can issue or reissue student ID cards.');
  }

  const [student, institute] = await Promise.all([
    UserModel.findOne({
      _id: studentId,
      instituteId: actor.instituteId,
      role: 'student',
    }).lean(),
    InstituteModel.findById(actor.instituteId)
      .select('name logoUrl code')
      .lean(),
  ]);

  if (!student) {
    throw AppError.notFound('Student not found in institute.');
  }
  if (student.status !== 'ACTIVE') {
    throw AppError.conflict('Cannot issue an ID card for an inactive or suspended student.');
  }

  const [classBatch, parentFallback] = await Promise.all([
    student.classId
      ? ClassBatchModel.findById(student.classId)
          .select('className batchName classCode batchCode')
          .lean()
      : null,
    !student.fatherName || !student.address
      ? resolveLinkedParentFallback(actor.instituteId, studentId)
      : null,
  ]);

  const verificationToken = generateOpaqueIdToken(24);
  const rollSlug = (student.rollNumber ?? studentId.slice(-4))
    .replace(/[^a-zA-Z0-9]/g, '')
    .toUpperCase();
  const cardNumber = `${institute?.code ?? 'APX'}-${rollSlug}-${verificationToken.slice(0, 6).toUpperCase()}`;

  const card = await StudentIdCardModel.findOneAndUpdate(
    { instituteId: actor.instituteId, studentId },
    {
      $set: {
        cardNumber,
        verificationToken,
        status: 'ACTIVE',
        issuedAt: new Date(),
        issuedById: actor.userId,
        revokedAt: null,
        revokedReason: null,
      },
    },
    { upsert: true, new: true },
  ).lean();

  await recordAuditLog({
    instituteId: actor.instituteId,
    category: 'ID_CARD',
    action: 'STUDENT_ID_CARD_ISSUED',
    actorId: actor.userId,
    actorName: actor.fullName,
    actorRole: actor.role,
    targetEntityType: 'StudentIdCard',
    targetEntityId: String(card._id),
    nextState: { studentId, cardNumber, status: 'ACTIVE' },
    reason,
    requestId: trace?.requestId,
    ipAddress: trace?.ipAddress,
  });

  return {
    cardId: String(card._id),
    uniqueId: studentId,
    cardNumber: card.cardNumber,
    status: card.status,
    issuedAt: card.issuedAt.toISOString(),
    instituteName: institute?.name ?? 'APEX SCHOOLER',
    instituteLogoUrl: institute?.logoUrl ?? null,
    studentPhotoUrl: student.avatarUrl ?? null,
    studentName: student.fullName,
    fatherName: student.fatherName ?? parentFallback?.fatherName ?? null,
    motherName: student.motherName ?? parentFallback?.motherName ?? null,
    studentAddress: student.address ?? parentFallback?.address ?? null,
    rollNumber: student.rollNumber ?? 'N/A',
    className: classBatch?.className ?? null,
    batchName: classBatch?.batchName ?? null,
    // QR payload strictly contains ONLY the opaque cryptographic verification identifier.
    qrPayload: card.verificationToken,
  };
}

export async function getStudentIdCard(
  actor: AuthenticatedActor,
  studentId: string,
) {
  const [student, card, institute] = await Promise.all([
    UserModel.findOne({
      _id: studentId,
      instituteId: actor.instituteId,
      role: 'student',
    }).lean(),
    StudentIdCardModel.findOne({
      instituteId: actor.instituteId,
      studentId,
    }).lean(),
    InstituteModel.findById(actor.instituteId)
      .select('name logoUrl')
      .lean(),
  ]);

  if (!student) {
    throw AppError.notFound('Student not found.');
  }

  await assertCanAccessStudentCardOrVerify(actor, student);

  if (!card) {
    throw AppError.notFound('Student ID card has not been issued yet.');
  }
  if (actor.role !== 'admin' && card.status !== 'ACTIVE') {
    throw AppError.forbidden('This student ID card has been revoked.');
  }

  const [classBatch, parentFallback] = await Promise.all([
    student.classId
      ? ClassBatchModel.findById(student.classId)
          .select('className batchName')
          .lean()
      : null,
    !student.fatherName || !student.address
      ? resolveLinkedParentFallback(actor.instituteId, studentId)
      : null,
  ]);

  return {
    cardId: String(card._id),
    uniqueId: studentId,
    cardNumber: card.cardNumber,
    status: card.status,
    issuedAt: card.issuedAt.toISOString(),
    instituteName: institute?.name ?? 'APEX SCHOOLER',
    instituteLogoUrl: institute?.logoUrl ?? null,
    studentPhotoUrl: student.avatarUrl ?? null,
    studentName: student.fullName,
    fatherName: student.fatherName ?? parentFallback?.fatherName ?? null,
    motherName: student.motherName ?? parentFallback?.motherName ?? null,
    studentAddress: student.address ?? parentFallback?.address ?? null,
    rollNumber: student.rollNumber ?? 'N/A',
    className: classBatch?.className ?? null,
    batchName: classBatch?.batchName ?? null,
    qrPayload: card.verificationToken,
  };
}

export async function revokeStudentIdCard(
  actor: AuthenticatedActor,
  studentId: string,
  reason: string,
  trace?: RequestTraceContext,
) {
  if (actor.role !== 'admin') {
    throw AppError.forbidden('Only administrators can revoke student ID cards.');
  }

  const card = await StudentIdCardModel.findOneAndUpdate(
    { instituteId: actor.instituteId, studentId, status: 'ACTIVE' },
    {
      $set: {
        status: 'REVOKED',
        revokedAt: new Date(),
        revokedReason: reason,
      },
    },
    { new: true },
  ).lean();

  if (!card) {
    throw AppError.notFound('Active student ID card was not found.');
  }

  await recordAuditLog({
    instituteId: actor.instituteId,
    category: 'ID_CARD',
    action: 'STUDENT_ID_CARD_REVOKED',
    actorId: actor.userId,
    actorName: actor.fullName,
    actorRole: actor.role,
    targetEntityType: 'StudentIdCard',
    targetEntityId: String(card._id),
    previousState: { status: 'ACTIVE' },
    nextState: { status: 'REVOKED' },
    reason,
    requestId: trace?.requestId,
    ipAddress: trace?.ipAddress,
  });

  return card;
}

export async function verifyStudentIdQr(
  actor: AuthenticatedActor,
  verificationToken: string,
  trace?: RequestTraceContext,
) {
  const card = await StudentIdCardModel.findOne({
    verificationToken: verificationToken.trim(),
    instituteId: actor.instituteId,
  }).lean();

  if (!card) {
    throw AppError.notFound('Unrecognized or invalid student ID QR token.');
  }

  const student = await UserModel.findOne({
    _id: card.studentId,
    instituteId: actor.instituteId,
    role: 'student',
  })
    .select('instituteId fullName fatherName rollNumber classId batchId avatarUrl status')
    .lean();

  if (!student) {
    throw AppError.notFound('Associated student record was not found.');
  }

  await assertCanAccessStudentCardOrVerify(actor, student);

  const institute = await InstituteModel.findById(actor.instituteId)
    .select('name logoUrl')
    .lean();

  if (card.status !== 'ACTIVE' || student.status !== 'ACTIVE') {
    await recordAuditLog({
      instituteId: actor.instituteId,
      category: 'ID_CARD',
      action: 'STUDENT_ID_QR_VERIFY_FAILED',
      actorId: actor.userId,
      actorName: actor.fullName,
      actorRole: actor.role,
      targetEntityType: 'StudentIdCard',
      targetEntityId: String(card._id),
      reason: 'Verification attempted for inactive or revoked student ID card.',
      requestId: trace?.requestId,
      ipAddress: trace?.ipAddress,
    });

    return {
      verified: false,
      cardStatus: card.status,
      accountStatus: student.status,
      instituteName: institute?.name ?? 'APEX SCHOOLER',
      reason: 'Student ID card is revoked or student account is inactive.',
    };
  }

  const classBatch = student.classId
    ? await ClassBatchModel.findById(student.classId)
        .select('className batchName')
        .lean()
    : null;

  return {
    verified: true,
    cardStatus: card.status,
    uniqueId: String(student._id),
    cardNumber: card.cardNumber,
    instituteName: institute?.name ?? 'APEX SCHOOLER',
    instituteLogoUrl: institute?.logoUrl ?? null,
    studentName: student.fullName,
    fatherName: student.fatherName ?? null,
    studentPhotoUrl: student.avatarUrl ?? null,
    rollNumber: student.rollNumber ?? 'N/A',
    className: classBatch?.className ?? null,
    batchName: classBatch?.batchName ?? null,
    issuedAt: card.issuedAt.toISOString(),
  };
}

export async function listStudentIdCards(actor: AuthenticatedActor) {
  const studentFilter: Record<string, unknown> = {
    instituteId: actor.instituteId,
    role: 'student',
  };

  if (actor.role === 'student') {
    studentFilter._id = actor.userId;
  } else if (actor.role === 'parent') {
    const parent = await UserModel.findById(actor.userId)
      .select('linkedStudentIds')
      .lean();
    studentFilter._id = { $in: parent?.linkedStudentIds ?? [] };
  } else if (actor.role === 'teacher') {
    const teacher = await UserModel.findById(actor.userId)
      .select('assignedClassIds')
      .lean();
    studentFilter.classId = { $in: teacher?.assignedClassIds ?? [] };
  }

  const [students, institute] = await Promise.all([
    UserModel.find(studentFilter)
      .select(
        'fullName fatherName motherName address rollNumber classId batchId avatarUrl status',
      )
      .sort({ rollNumber: 1, fullName: 1 })
      .limit(200)
      .lean(),
    InstituteModel.findById(actor.instituteId).select('name logoUrl').lean(),
  ]);

  const studentIds = students.map((s) => String(s._id));
  const classIds = Array.from(
    new Set(students.map((s) => s.classId).filter((id): id is string => Boolean(id))),
  );

  const [cards, classes, rawParents] = await Promise.all([
    studentIds.length > 0
      ? StudentIdCardModel.find({
          instituteId: actor.instituteId,
          studentId: { $in: studentIds },
        }).lean()
      : [],
    classIds.length > 0
      ? ClassBatchModel.find({ _id: { $in: classIds } })
          .select('className batchName')
          .lean()
      : [],
    studentIds.length > 0
      ? UserModel.find({
          instituteId: actor.instituteId,
          role: 'parent',
          linkedStudentIds: { $in: studentIds },
        })
          .select('role fullName fatherName motherName address linkedStudentIds')
          .lean()
      : [],
  ]);

  const cardByStudentId = new Map(cards.map((c) => [c.studentId, c]));
  const classById = new Map(classes.map((c) => [String(c._id), c]));
  const parentByStudentId = new Map<
    string,
    {
      readonly fatherName?: string;
      readonly motherName?: string;
      readonly address?: string;
    }
  >();
  if (Array.isArray(rawParents)) {
    for (const p of rawParents) {
      if (p.role !== 'parent') continue;
      for (const sid of p.linkedStudentIds ?? []) {
        if (!parentByStudentId.has(sid)) {
          parentByStudentId.set(sid, {
            fatherName: p.fatherName ?? p.fullName,
            motherName: p.motherName,
            address: p.address,
          });
        }
      }
    }
  }

  return students.map((student) => {
    const studentId = String(student._id);
    const card = cardByStudentId.get(studentId) ?? null;
    const classBatch = student.classId ? classById.get(student.classId) : null;
    const linkedParent = parentByStudentId.get(studentId);
    return {
      studentId,
      studentName: student.fullName,
      fatherName: student.fatherName ?? linkedParent?.fatherName ?? null,
      motherName: student.motherName ?? linkedParent?.motherName ?? null,
      studentAddress: student.address ?? linkedParent?.address ?? null,
      rollNumber: student.rollNumber ?? '',
      classId: student.classId ?? null,
      batchId: student.batchId ?? null,
      className: classBatch?.className ?? null,
      batchName: classBatch?.batchName ?? null,
      studentPhotoUrl: student.avatarUrl ?? null,
      accountStatus: student.status,
      instituteName: institute?.name ?? 'APEX SCHOOLER',
      instituteLogoUrl: institute?.logoUrl ?? null,
      cardId: card ? String(card._id) : null,
      cardNumber: card?.cardNumber ?? null,
      verificationToken: card?.verificationToken ?? null,
      cardStatus: card?.status ?? 'UNISSUED',
      issuedAt: card?.issuedAt ? card.issuedAt.toISOString() : null,
      revokedAt: card?.revokedAt ? card.revokedAt.toISOString() : null,
      revokedReason: card?.revokedReason ?? null,
    };
  });
}
