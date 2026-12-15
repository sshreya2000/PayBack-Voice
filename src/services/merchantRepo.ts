import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../lib/firebase';
import {
  deriveOutletNameFromUser,
  deriveUserDisplayName,
  getLastSyncedLoginSignature,
  hasCustomOutletOverride,
  isGenericOutletName,
  setCustomOutletOverride,
  setLastSyncedLoginSignature,
} from '../lib/identity';
import { calculateOutstandingPaise, generateId, rupeesToPaise } from '../lib/money';
import type { User } from 'firebase/auth';
import type {
  AuditCategory,
  BusinessCategory,
  Customer,
  CustomerPromise,
  Deal,
  DealStatus,
  MerchantMember,
  MerchantProfile,
  NotificationLog,
  PaymentRecord,
  ReminderRecord,
} from '../types/domain';

function requireCurrentUser() {
  const user = auth.currentUser;
  if (!user) throw new Error('You must be signed in to perform this action.');
  return user;
}

export async function appendAuditLog(
  merchantId: string,
  params: {
    category: AuditCategory;
    action: string;
    entityType: string;
    entityId: string;
    summary: string;
    actorRole?: string;
  },
): Promise<void> {
  const user = requireCurrentUser();
  const logId = generateId('aud');
  const path = `merchants/${merchantId}/auditLogs/${logId}`;
  try {
    await setDoc(doc(db, 'merchants', merchantId, 'auditLogs', logId), {
      merchantId,
      ownerUid: user.uid,
      actorUid: user.uid,
      actorEmail: (user.email || '').slice(0, 160),
      actorRole: (params.actorRole || 'MERCHANT_OWNER').slice(0, 40),
      category: params.category,
      action: params.action.slice(0, 120),
      entityType: params.entityType.slice(0, 64),
      entityId: params.entityId.slice(0, 128),
      summary: params.summary.slice(0, 500),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function bootstrapMerchantWorkspace(input: {
  storeName: string;
  businessCategory: BusinessCategory;
  phone: string;
  city: string;
  timezone: string;
}): Promise<void> {
  const user = requireCurrentUser();
  const uid = user.uid;
  const resolvedEmail = (user.email || `${uid.slice(0, 8)}@merchant.local`).slice(0, 160);
  const resolvedDisplayName = deriveUserDisplayName(user);
  const resolvedStoreName = (input.storeName.trim() || deriveOutletNameFromUser(user)).slice(0, 120);
  const batch = writeBatch(db);

  batch.set(doc(db, 'users', uid), {
    uid,
    email: resolvedEmail,
    displayName: resolvedDisplayName.slice(0, 120),
    merchantId: uid,
    role: 'MERCHANT_OWNER',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  batch.set(doc(db, 'merchants', uid), {
    ownerUid: uid,
    storeName: resolvedStoreName,
    businessCategory: input.businessCategory,
    phone: input.phone.trim().slice(0, 32),
    city: input.city.trim().slice(0, 80),
    currency: 'INR',
    timezone: input.timezone.trim().slice(0, 64) || 'Asia/Kolkata',
    quietHoursStart: '21:00',
    quietHoursEnd: '09:00',
    whatsappNotificationsEnabled: true,
    autoRemindersEnabled: true,
    onboardingCompleted: true,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `merchants/${uid}`);
  }

  // Track whether merchant chose a custom store name distinct from login-derived outlet name
  setCustomOutletOverride(uid, resolvedStoreName !== deriveOutletNameFromUser(user));
  setLastSyncedLoginSignature(uid, `${user.email || ''}|${user.displayName || ''}`);

  // Create owner member record & initial audit log after merchant doc exists
  const ownerMemberId = `mem_${uid.slice(0, 16)}`;
  try {
    await setDoc(doc(db, 'merchants', uid, 'members', ownerMemberId), {
      merchantId: uid,
      ownerUid: uid,
      email: resolvedEmail,
      fullName: resolvedDisplayName.slice(0, 100),
      role: 'MERCHANT_OWNER',
      canApproveDeals: true,
      status: 'ACTIVE',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `merchants/${uid}/members/${ownerMemberId}`);
  }

  await appendAuditLog(uid, {
    category: 'AUTH',
    action: 'MERCHANT_ONBOARDED',
    entityType: 'Merchant',
    entityId: uid,
    summary: `Initialized merchant workspace "${resolvedStoreName}" (${input.timezone}).`,
  });
}

/**
 * Syncs authenticated Firebase user profile details to user, owner member,
 * and outlet name (when unset, generic, login details changed, or explicitly requested).
 */
export async function syncMerchantAuthIdentity(
  merchant: MerchantProfile,
  user: User,
  options?: { forceOutletSync?: boolean },
): Promise<string | null> {
  const uid = user.uid;
  if (!uid || merchant.id !== uid) return null;

  const desiredDisplayName = deriveUserDisplayName(user);
  const desiredOutlet = deriveOutletNameFromUser(user);
  const loginSig = `${user.email || ''}|${user.displayName || ''}`;
  const prevSig = getLastSyncedLoginSignature(uid);
  const customOverride = hasCustomOutletOverride(uid);

  const shouldSyncOutlet =
    Boolean(options?.forceOutletSync) ||
    isGenericOutletName(merchant.storeName) ||
    (!customOverride && merchant.storeName.trim() !== desiredOutlet) ||
    (prevSig !== '' && prevSig !== loginSig && !customOverride);

  try {
    const userRef = doc(db, 'users', uid);
    const userSnap = await getDoc(userRef);
    if (userSnap.exists() && userSnap.data()?.displayName !== desiredDisplayName) {
      await updateDoc(userRef, {
        displayName: desiredDisplayName.slice(0, 120),
        updatedAt: serverTimestamp(),
      });
    }
  } catch {
    // Non-fatal sync
  }

  try {
    const ownerMemberRef = doc(db, 'merchants', merchant.id, 'members', `mem_${uid.slice(0, 16)}`);
    const memberSnap = await getDoc(ownerMemberRef);
    if (memberSnap.exists() && memberSnap.data()?.fullName !== desiredDisplayName.slice(0, 100)) {
      await updateDoc(ownerMemberRef, {
        fullName: desiredDisplayName.slice(0, 100),
        updatedAt: serverTimestamp(),
      });
    }
  } catch {
    // Non-fatal sync
  }

  setLastSyncedLoginSignature(uid, loginSig);

  if (shouldSyncOutlet && merchant.storeName.trim() !== desiredOutlet) {
    await updateDoc(doc(db, 'merchants', merchant.id), {
      storeName: desiredOutlet,
      updatedAt: serverTimestamp(),
    });
    setCustomOutletOverride(uid, false);
    return desiredOutlet;
  }

  if (options?.forceOutletSync) {
    setCustomOutletOverride(uid, false);
  }
  return null;
}

export async function updateMerchantSettings(
  merchantId: string,
  updates: Partial<
    Pick<
      MerchantProfile,
      | 'storeName'
      | 'businessCategory'
      | 'phone'
      | 'city'
      | 'timezone'
      | 'quietHoursStart'
      | 'quietHoursEnd'
      | 'whatsappNotificationsEnabled'
      | 'autoRemindersEnabled'
    >
  >,
): Promise<void> {
  const path = `merchants/${merchantId}`;
  try {
    await updateDoc(doc(db, 'merchants', merchantId), {
      ...updates,
      updatedAt: serverTimestamp(),
    });
    await appendAuditLog(merchantId, {
      category: 'AUTH',
      action: 'SETTINGS_UPDATED',
      entityType: 'Merchant',
      entityId: merchantId,
      summary: `Updated merchant profile & notification settings.`,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function createCustomer(
  merchantId: string,
  input: { name: string; phone: string; email: string; address: string; notes: string },
): Promise<string> {
  const user = requireCurrentUser();
  const customerId = generateId('cust');
  const path = `merchants/${merchantId}/customers/${customerId}`;
  try {
    await setDoc(doc(db, 'merchants', merchantId, 'customers', customerId), {
      merchantId,
      ownerUid: user.uid,
      name: input.name.trim().slice(0, 120),
      phone: input.phone.trim().slice(0, 32),
      email: input.email.trim().slice(0, 160),
      address: input.address.trim().slice(0, 300),
      notes: input.notes.trim().slice(0, 1000),
      optedOutReminders: false,
      totalDealsCount: 0,
      totalAgreedPaise: 0,
      totalPaidPaise: 0,
      outstandingPaise: 0,
      lastPromiseText: '',
      lastPromiseDate: '',
      version: 1,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await appendAuditLog(merchantId, {
      category: 'CUSTOMER',
      action: 'CUSTOMER_CREATED',
      entityType: 'Customer',
      entityId: customerId,
      summary: `Added customer "${input.name.trim()}" (${input.phone.trim() || 'no phone'}).`,
    });
    return customerId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function updateCustomer(
  merchantId: string,
  customer: Customer,
  updates: Partial<
    Pick<
      Customer,
      | 'name'
      | 'phone'
      | 'email'
      | 'address'
      | 'notes'
      | 'optedOutReminders'
      | 'totalDealsCount'
      | 'totalAgreedPaise'
      | 'totalPaidPaise'
      | 'outstandingPaise'
      | 'lastPromiseText'
      | 'lastPromiseDate'
    >
  >,
): Promise<void> {
  const path = `merchants/${merchantId}/customers/${customer.id}`;
  try {
    await updateDoc(doc(db, 'merchants', merchantId, 'customers', customer.id), {
      ...updates,
      version: customer.version + 1,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function createDealRecord(
  merchantId: string,
  input: {
    customerId?: string;
    customerName: string;
    customerPhone: string;
    productName: string;
    quantity: number;
    quotedPaise: number;
    agreedPaise: number;
    discountPaise: number;
    advanceMentionedPaise: number;
    status: DealStatus;
    offerExpiryDate: string;
    paymentDueDate: string;
    paymentTerms: string;
    additionalPromises: string;
    language: string;
    transcript: string;
    confidence: number;
    missingFields: string[];
    source: 'VOICE' | 'MANUAL';
    voiceJobId: string;
  },
): Promise<string> {
  const user = requireCurrentUser();
  const dealId = generateId('deal');
  const path = `merchants/${merchantId}/deals/${dealId}`;

  const agreed = Math.max(0, Math.trunc(input.agreedPaise));
  // CRITICAL: Advance mentioned in speech is NEVER treated as verified paid!
  const verifiedPaid = 0;
  const outstanding = calculateOutstandingPaise(agreed, verifiedPaid);

  try {
    await setDoc(doc(db, 'merchants', merchantId, 'deals', dealId), {
      merchantId,
      ownerUid: user.uid,
      customerId: (input.customerId || '').slice(0, 128),
      customerName: input.customerName.trim().slice(0, 120) || 'Unnamed Customer',
      customerPhone: input.customerPhone.trim().slice(0, 32),
      productName: input.productName.trim().slice(0, 200) || 'Custom Order',
      quantity: Math.max(1, Math.trunc(input.quantity || 1)),
      quotedPaise: Math.max(0, Math.trunc(input.quotedPaise)),
      agreedPaise: agreed,
      discountPaise: Math.max(0, Math.trunc(input.discountPaise)),
      advanceMentionedPaise: Math.max(0, Math.trunc(input.advanceMentionedPaise)),
      verifiedPaidPaise: verifiedPaid,
      outstandingPaise: outstanding,
      currency: 'INR',
      status: input.status,
      offerExpiryDate: input.offerExpiryDate.slice(0, 32),
      paymentDueDate: input.paymentDueDate.slice(0, 32),
      paymentTerms: input.paymentTerms.slice(0, 500),
      additionalPromises: input.additionalPromises.slice(0, 1000),
      language: input.language.slice(0, 40) || 'English',
      transcript: input.transcript.slice(0, 4000),
      confidence: Math.max(0, Math.min(1, Number(input.confidence || 1))),
      missingFields: input.missingFields.slice(0, 15).map((f) => String(f).slice(0, 64)),
      source: input.source,
      voiceJobId: input.voiceJobId.slice(0, 128),
      approvedByUid: input.status === 'ACTIVE' || input.status === 'APPROVED' ? user.uid : '',
      version: 1,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    await appendAuditLog(merchantId, {
      category: 'DEAL',
      action: input.source === 'VOICE' ? 'VOICE_DEAL_CAPTURED' : 'MANUAL_DEAL_CREATED',
      entityType: 'Deal',
      entityId: dealId,
      summary: `Created ${input.status} deal for ${input.customerName} — ${input.productName}.`,
    });

    return dealId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function updateAndApproveDeal(
  merchantId: string,
  deal: Deal,
  customers: Customer[],
  updates: {
    customerName: string;
    customerPhone: string;
    productName: string;
    quantity: number;
    quotedPaise: number;
    agreedPaise: number;
    discountPaise: number;
    advanceMentionedPaise: number;
    offerExpiryDate: string;
    paymentDueDate: string;
    paymentTerms: string;
    additionalPromises: string;
    nextStatus: DealStatus;
  },
): Promise<{ customerId: string }> {
  const user = requireCurrentUser();

  // Optimistic lock verification against current Firestore version
  const dealRef = doc(db, 'merchants', merchantId, 'deals', deal.id);
  const latestSnap = await getDoc(dealRef);
  if (latestSnap.exists()) {
    const latestVersion = Number(latestSnap.data().version || 1);
    if (latestVersion !== deal.version) {
      throw new Error(
        `Optimistic lock conflict: Deal was modified concurrently (expected v${deal.version}, found v${latestVersion}). Please refresh and retry.`,
      );
    }
  }

  let linkedCustomerId = deal.customerId;
  const matchedCustomer =
    customers.find((c) => c.id === linkedCustomerId) ||
    customers.find(
      (c) =>
        c.name.trim().toLowerCase() === updates.customerName.trim().toLowerCase() ||
        (updates.customerPhone.trim() && c.phone.trim() === updates.customerPhone.trim()),
    );

  const isApprovingNow =
    ['APPROVED', 'ACTIVE'].includes(updates.nextStatus) &&
    ['DRAFT', 'PROCESSING', 'NEEDS_REVIEW'].includes(deal.status);

  if (matchedCustomer) {
    linkedCustomerId = matchedCustomer.id;
  } else if (isApprovingNow) {
    linkedCustomerId = await createCustomer(merchantId, {
      name: updates.customerName,
      phone: updates.customerPhone,
      email: '',
      address: '',
      notes: `Auto-linked from deal: ${updates.productName}`,
    });
  }

  const agreed = Math.max(0, Math.trunc(updates.agreedPaise));
  const outstanding = calculateOutstandingPaise(agreed, deal.verifiedPaidPaise);
  const missingFields: string[] = [];
  if (!updates.customerPhone.trim()) missingFields.push('customerPhone');
  if (!updates.paymentDueDate.trim()) missingFields.push('paymentDueDate');
  if (agreed <= 0) missingFields.push('agreedPrice');

  const path = `merchants/${merchantId}/deals/${deal.id}`;
  try {
    await updateDoc(dealRef, {
      customerId: linkedCustomerId,
      customerName: updates.customerName.trim().slice(0, 120),
      customerPhone: updates.customerPhone.trim().slice(0, 32),
      productName: updates.productName.trim().slice(0, 200),
      quantity: Math.max(1, Math.trunc(updates.quantity)),
      quotedPaise: Math.max(0, Math.trunc(updates.quotedPaise)),
      agreedPaise: agreed,
      discountPaise: Math.max(0, Math.trunc(updates.discountPaise)),
      advanceMentionedPaise: Math.max(0, Math.trunc(updates.advanceMentionedPaise)),
      outstandingPaise: outstanding,
      status: updates.nextStatus,
      offerExpiryDate: updates.offerExpiryDate.slice(0, 32),
      paymentDueDate: updates.paymentDueDate.slice(0, 32),
      paymentTerms: updates.paymentTerms.slice(0, 500),
      additionalPromises: updates.additionalPromises.slice(0, 1000),
      missingFields,
      approvedByUid: isApprovingNow ? user.uid : deal.approvedByUid,
      version: deal.version + 1,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }

  // Update customer memory totals & promise record upon approval
  if (isApprovingNow && linkedCustomerId) {
    const custSnap = await getDoc(doc(db, 'merchants', merchantId, 'customers', linkedCustomerId));
    if (custSnap.exists()) {
      const cData = custSnap.data() as Customer;
      const promiseText =
        updates.additionalPromises.trim() ||
        (updates.paymentDueDate
          ? `Promised balance payment for ${updates.productName} by ${updates.paymentDueDate}`
          : '');
      await updateDoc(doc(db, 'merchants', merchantId, 'customers', linkedCustomerId), {
        phone: cData.phone || updates.customerPhone.trim().slice(0, 32),
        totalDealsCount: (cData.totalDealsCount || 0) + 1,
        totalAgreedPaise: (cData.totalAgreedPaise || 0) + agreed,
        outstandingPaise: (cData.outstandingPaise || 0) + outstanding,
        lastPromiseText: promiseText ? promiseText.slice(0, 300) : cData.lastPromiseText || '',
        lastPromiseDate: updates.paymentDueDate || cData.lastPromiseDate || '',
        version: (cData.version || 1) + 1,
        updatedAt: serverTimestamp(),
      });

      if (promiseText) {
        await createPromiseRecord(merchantId, {
          customerId: linkedCustomerId,
          dealId: deal.id,
          customerName: updates.customerName,
          promiseText,
          promisedDate: updates.paymentDueDate || updates.offerExpiryDate || '',
          promisedAmountPaise: outstanding,
          source: deal.source === 'VOICE' ? 'VOICE_EXTRACTION' : 'MANUAL',
        });
      }
    }
  }

  await appendAuditLog(merchantId, {
    category: 'DEAL',
    action: isApprovingNow ? 'DEAL_APPROVED' : 'DEAL_UPDATED',
    entityType: 'Deal',
    entityId: deal.id,
    summary: `${isApprovingNow ? 'Approved' : 'Updated'} deal v${deal.version + 1} (${updates.customerName} — ${updates.productName}, status ${updates.nextStatus}).`,
  });

  return { customerId: linkedCustomerId };
}

export async function createPaymentLinkRecord(
  merchantId: string,
  params: {
    deal: Deal;
    amountPaise: number;
    provider: 'MOCK_RAZORPAY' | 'RAZORPAY_TEST' | 'UPI_DIRECT';
    paymentLinkId: string;
    paymentLinkUrl: string;
    expiresAt: string;
  },
): Promise<string> {
  const user = requireCurrentUser();
  const paymentId = generateId('pay');
  const path = `merchants/${merchantId}/payments/${paymentId}`;
  try {
    await setDoc(doc(db, 'merchants', merchantId, 'payments', paymentId), {
      merchantId,
      ownerUid: user.uid,
      dealId: params.deal.id,
      customerId: params.deal.customerId || '',
      customerName: params.deal.customerName,
      provider: params.provider,
      providerEventId: '',
      paymentLinkId: params.paymentLinkId.slice(0, 128),
      paymentLinkUrl: params.paymentLinkUrl.slice(0, 400),
      amountPaise: Math.max(1, Math.trunc(params.amountPaise)),
      currency: 'INR',
      status: 'LINK_CREATED',
      webhookVerified: false,
      webhookSignature: '',
      paymentMethod: '',
      expiresAt: params.expiresAt.slice(0, 64),
      settledAt: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    await appendAuditLog(merchantId, {
      category: 'PAYMENT',
      action: 'PAYMENT_LINK_CREATED',
      entityType: 'Payment',
      entityId: paymentId,
      summary: `Generated ${params.provider} link ${params.paymentLinkId} for ₹${(params.amountPaise / 100).toLocaleString('en-IN')} (${params.deal.customerName}).`,
    });

    return paymentId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function settlePaymentViaVerifiedWebhook(
  merchantId: string,
  payment: PaymentRecord,
  deal: Deal,
  customer: Customer | undefined,
  webhookResult: {
    providerEventId: string;
    webhookSignature: string;
    paymentMethod: string;
    settledAt: string;
    outcome?: 'PAID' | 'PENDING' | 'FAILED';
    isSimulated?: boolean;
    realGatewayVerified?: boolean;
  },
): Promise<void> {
  const paymentPath = `merchants/${merchantId}/payments/${payment.id}`;
  const dealPath = `merchants/${merchantId}/deals/${deal.id}`;

  const outcome = webhookResult.outcome || 'PAID';
  const isMock = webhookResult.isSimulated ?? payment.provider === 'MOCK_RAZORPAY';
  // STRICT INVARIANT: Never treat a mock payment as a real verified payment
  const realVerified = isMock ? false : Boolean(webhookResult.realGatewayVerified);

  try {
    await updateDoc(doc(db, 'merchants', merchantId, 'payments', payment.id), {
      status: outcome,
      webhookVerified: realVerified,
      webhookSignature: webhookResult.webhookSignature.slice(0, 200),
      providerEventId: webhookResult.providerEventId.slice(0, 128),
      paymentMethod: webhookResult.paymentMethod.slice(0, 64),
      settledAt: outcome === 'PAID' ? webhookResult.settledAt.slice(0, 64) : '',
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, paymentPath);
  }

  if (outcome !== 'PAID') {
    await appendAuditLog(merchantId, {
      category: 'WEBHOOK',
      action: outcome === 'FAILED' ? 'PAYMENT_SIMULATED_FAILED' : 'PAYMENT_SIMULATED_PENDING',
      entityType: 'Payment',
      entityId: payment.id,
      summary: `${isMock ? 'Mock sandbox' : 'Gateway'} webhook ${webhookResult.providerEventId}: payment marked ${outcome} (no balance credited).`,
    });
    return;
  }

  const newVerifiedPaid = deal.verifiedPaidPaise + payment.amountPaise;
  const newOutstanding = calculateOutstandingPaise(deal.agreedPaise, newVerifiedPaid);
  const newDealStatus: DealStatus = newOutstanding === 0 ? 'COMPLETED' : 'PARTIALLY_PAID';

  try {
    await updateDoc(doc(db, 'merchants', merchantId, 'deals', deal.id), {
      verifiedPaidPaise: newVerifiedPaid,
      outstandingPaise: newOutstanding,
      status: newDealStatus,
      version: deal.version + 1,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, dealPath);
  }

  if (customer) {
    const newCustPaid = customer.totalPaidPaise + payment.amountPaise;
    const newCustOutstanding = Math.max(0, customer.outstandingPaise - payment.amountPaise);
    await updateCustomer(merchantId, customer, {
      totalPaidPaise: newCustPaid,
      outstandingPaise: newCustOutstanding,
    });
  }

  await appendAuditLog(merchantId, {
    category: 'WEBHOOK',
    action: isMock ? 'MOCK_PAYMENT_SIMULATED_PAID' : 'PAYMENT_WEBHOOK_VERIFIED',
    entityType: 'Payment',
    entityId: payment.id,
    summary: isMock
      ? `Mock sandbox simulated PAID (${webhookResult.providerEventId}, NOT real bank-verified): ₹${(payment.amountPaise / 100).toLocaleString('en-IN')} via ${webhookResult.paymentMethod}. Deal now ${newDealStatus}.`
      : `Verified live gateway HMAC webhook ${webhookResult.providerEventId}: settled ₹${(payment.amountPaise / 100).toLocaleString('en-IN')} via ${webhookResult.paymentMethod}. Deal now ${newDealStatus}.`,
  });
}

export async function refundPaymentRecord(
  merchantId: string,
  payment: PaymentRecord,
): Promise<void> {
  const path = `merchants/${merchantId}/payments/${payment.id}`;
  try {
    await updateDoc(doc(db, 'merchants', merchantId, 'payments', payment.id), {
      status: 'REFUNDED',
      updatedAt: serverTimestamp(),
    });
    await appendAuditLog(merchantId, {
      category: 'PAYMENT',
      action: 'PAYMENT_REFUNDED',
      entityType: 'Payment',
      entityId: payment.id,
      summary: `Marked payment ${payment.paymentLinkId} (₹${(payment.amountPaise / 100).toLocaleString('en-IN')}) as REFUNDED.`,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function createReminderRecord(
  merchantId: string,
  params: {
    deal: Deal;
    templateName: string;
    messagePreview: string;
    scheduledFor: string;
    status: 'PENDING_APPROVAL' | 'SCHEDULED';
  },
): Promise<string> {
  const user = requireCurrentUser();
  const reminderId = generateId('rem');
  const path = `merchants/${merchantId}/reminders/${reminderId}`;
  try {
    await setDoc(doc(db, 'merchants', merchantId, 'reminders', reminderId), {
      merchantId,
      ownerUid: user.uid,
      dealId: params.deal.id,
      customerId: params.deal.customerId || '',
      customerName: params.deal.customerName,
      customerPhone: params.deal.customerPhone || '',
      channel: 'WHATSAPP_MOCK',
      templateName: params.templateName.slice(0, 80),
      messagePreview: params.messagePreview.slice(0, 1000),
      scheduledFor: params.scheduledFor.slice(0, 64),
      status: params.status,
      retryCount: 0,
      lastError: '',
      approvedByUid: params.status === 'SCHEDULED' ? user.uid : '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    await appendAuditLog(merchantId, {
      category: 'REMINDER',
      action: 'REMINDER_CREATED',
      entityType: 'Reminder',
      entityId: reminderId,
      summary: `Scheduled reminder (${params.templateName}) for ${params.deal.customerName} on ${params.scheduledFor}.`,
    });

    return reminderId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function updateReminderRecord(
  merchantId: string,
  reminderId: string,
  updates: Partial<
    Pick<
      ReminderRecord,
      'scheduledFor' | 'messagePreview' | 'status' | 'retryCount' | 'lastError' | 'approvedByUid'
    >
  >,
): Promise<void> {
  const path = `merchants/${merchantId}/reminders/${reminderId}`;
  try {
    await updateDoc(doc(db, 'merchants', merchantId, 'reminders', reminderId), {
      ...updates,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function logNotificationEvent(
  merchantId: string,
  params: {
    dealId: string;
    customerName: string;
    recipientPhone: string;
    channel: 'WHATSAPP_MOCK' | 'WHATSAPP_CLOUD';
    eventType: NotificationLog['eventType'];
    messageBody: string;
    providerMode: 'MOCK' | 'LIVE';
    deliveryState: NotificationLog['deliveryState'];
    providerMessageId: string;
  },
): Promise<string> {
  const user = requireCurrentUser();
  const notifId = generateId('ntf');
  const path = `merchants/${merchantId}/notifications/${notifId}`;
  try {
    await setDoc(doc(db, 'merchants', merchantId, 'notifications', notifId), {
      merchantId,
      ownerUid: user.uid,
      dealId: params.dealId.slice(0, 128),
      customerName: params.customerName.slice(0, 120),
      recipientPhone: params.recipientPhone.slice(0, 32),
      channel: params.channel,
      eventType: params.eventType,
      messageBody: params.messageBody.slice(0, 1200),
      providerMode: params.providerMode,
      deliveryState: params.deliveryState,
      providerMessageId: params.providerMessageId.slice(0, 128),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return notifId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function createPromiseRecord(
  merchantId: string,
  params: {
    customerId: string;
    dealId: string;
    customerName: string;
    promiseText: string;
    promisedDate: string;
    promisedAmountPaise: number;
    source: CustomerPromise['source'];
  },
): Promise<string> {
  const user = requireCurrentUser();
  const promiseId = generateId('prm');
  const path = `merchants/${merchantId}/promises/${promiseId}`;
  try {
    await setDoc(doc(db, 'merchants', merchantId, 'promises', promiseId), {
      merchantId,
      ownerUid: user.uid,
      customerId: params.customerId,
      dealId: params.dealId.slice(0, 128),
      customerName: params.customerName.slice(0, 120),
      promiseText: params.promiseText.slice(0, 500),
      promisedDate: params.promisedDate.slice(0, 32),
      promisedAmountPaise: Math.max(0, Math.trunc(params.promisedAmountPaise)),
      status: 'OPEN',
      source: params.source,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return promiseId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function updatePromiseStatus(
  merchantId: string,
  promiseId: string,
  status: CustomerPromise['status'],
): Promise<void> {
  const path = `merchants/${merchantId}/promises/${promiseId}`;
  try {
    await updateDoc(doc(db, 'merchants', merchantId, 'promises', promiseId), {
      status,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function inviteMerchantMember(
  merchantId: string,
  input: { fullName: string; email: string; role: 'MERCHANT_OWNER' | 'MERCHANT_EMPLOYEE'; canApproveDeals: boolean },
): Promise<string> {
  const user = requireCurrentUser();
  const memberId = generateId('mem');
  const path = `merchants/${merchantId}/members/${memberId}`;
  try {
    await setDoc(doc(db, 'merchants', merchantId, 'members', memberId), {
      merchantId,
      ownerUid: user.uid,
      email: input.email.trim().slice(0, 160),
      fullName: input.fullName.trim().slice(0, 100),
      role: input.role,
      canApproveDeals: input.role === 'MERCHANT_OWNER' ? true : input.canApproveDeals,
      status: 'INVITED',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await appendAuditLog(merchantId, {
      category: 'AUTH',
      action: 'EMPLOYEE_INVITED',
      entityType: 'MerchantMember',
      entityId: memberId,
      summary: `Invited ${input.fullName.trim()} (${input.email.trim()}) as ${input.role}.`,
    });
    return memberId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function updateMerchantMember(
  merchantId: string,
  memberId: string,
  updates: Partial<Pick<MerchantMember, 'role' | 'canApproveDeals' | 'status' | 'fullName'>>,
): Promise<void> {
  const path = `merchants/${merchantId}/members/${memberId}`;
  try {
    await updateDoc(doc(db, 'merchants', merchantId, 'members', memberId), {
      ...updates,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function removeMerchantMember(merchantId: string, memberId: string): Promise<void> {
  const path = `merchants/${merchantId}/members/${memberId}`;
  try {
    await deleteDoc(doc(db, 'merchants', merchantId, 'members', memberId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

/**
 * Explicit user-triggered sample Indian MSME workspace seeder (bounded <= 10 docs).
 * Follows the exact Priya Sharma 3-seater teak sofa story from the AIBridge pitch.
 */
export async function seedSampleRetailWorkspace(merchantId: string): Promise<void> {
  const user = requireCurrentUser();
  const uid = user.uid;

  const custPriya = generateId('cust');
  const custArjun = generateId('cust');
  const custMeera = generateId('cust');

  const dealPriya = generateId('deal');
  const dealArjun = generateId('deal');
  const dealMeera = generateId('deal');

  const today = new Date();
  const fmt = (offsetDays: number) => {
    const d = new Date(today.getTime() + offsetDays * 86400_000);
    return d.toISOString().slice(0, 10);
  };

  // Create customers
  await Promise.all([
    setDoc(doc(db, 'merchants', merchantId, 'customers', custPriya), {
      merchantId,
      ownerUid: uid,
      name: 'Priya Sharma',
      phone: '+91 98450 22190',
      email: 'priya.sharma@example.in',
      address: 'Indiranagar 12th Main, Bengaluru',
      notes: 'Repeat furniture customer. Prefers morning WhatsApp reminders.',
      optedOutReminders: false,
      totalDealsCount: 1,
      totalAgreedPaise: rupeesToPaise(25500),
      totalPaidPaise: rupeesToPaise(2000),
      outstandingPaise: rupeesToPaise(23500),
      lastPromiseText: 'Will pay remaining ₹23,500 via UPI before Monday delivery.',
      lastPromiseDate: fmt(2),
      version: 1,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
    setDoc(doc(db, 'merchants', merchantId, 'customers', custArjun), {
      merchantId,
      ownerUid: uid,
      name: 'Arjun Nair',
      phone: '+91 99001 44812',
      email: 'arjun.nair@example.in',
      address: 'Koramangala 4th Block, Bengaluru',
      notes: 'Bulk home office setup buyer.',
      optedOutReminders: false,
      totalDealsCount: 1,
      totalAgreedPaise: rupeesToPaise(42000),
      totalPaidPaise: rupeesToPaise(15000),
      outstandingPaise: rupeesToPaise(27000),
      lastPromiseText: 'Promised ₹27,000 settlement after invoice check.',
      lastPromiseDate: fmt(-3),
      version: 1,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
    setDoc(doc(db, 'merchants', merchantId, 'customers', custMeera), {
      merchantId,
      ownerUid: uid,
      name: 'Meera Kulkarni',
      phone: '+91 97412 66301',
      email: '',
      address: 'Jayanagar 3rd Block, Bengaluru',
      notes: 'Paid promptly via UPI on previous orders.',
      optedOutReminders: false,
      totalDealsCount: 1,
      totalAgreedPaise: rupeesToPaise(18500),
      totalPaidPaise: rupeesToPaise(18500),
      outstandingPaise: 0,
      lastPromiseText: 'Paid in full via UPI.',
      lastPromiseDate: fmt(-5),
      version: 1,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
  ]);

  // Create deals
  await Promise.all([
    setDoc(doc(db, 'merchants', merchantId, 'deals', dealPriya), {
      merchantId,
      ownerUid: uid,
      customerId: custPriya,
      customerName: 'Priya Sharma',
      customerPhone: '+91 98450 22190',
      productName: '3-Seater Teak Wood Sofa',
      quantity: 1,
      quotedPaise: rupeesToPaise(27000),
      agreedPaise: rupeesToPaise(25500),
      discountPaise: rupeesToPaise(1500),
      advanceMentionedPaise: rupeesToPaise(2000),
      verifiedPaidPaise: rupeesToPaise(2000),
      outstandingPaise: rupeesToPaise(23500),
      currency: 'INR',
      status: 'PARTIALLY_PAID',
      offerExpiryDate: fmt(1),
      paymentDueDate: fmt(2),
      paymentTerms: '₹2,000 advance verified; ₹23,500 due via UPI before dispatch.',
      additionalPromises: 'Deliver on Monday morning after balance confirmation.',
      language: 'English',
      transcript: 'Priya wants the 3-seater teak sofa. Offered 25,500 till Friday. Paid 2,000 advance.',
      confidence: 0.96,
      missingFields: [],
      source: 'VOICE',
      voiceJobId: 'vjob_seed_priya',
      approvedByUid: uid,
      version: 1,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
    setDoc(doc(db, 'merchants', merchantId, 'deals', dealArjun), {
      merchantId,
      ownerUid: uid,
      customerId: custArjun,
      customerName: 'Arjun Nair',
      customerPhone: '+91 99001 44812',
      productName: 'Solid Oak Executive Desk + Ergonomic Chair',
      quantity: 1,
      quotedPaise: rupeesToPaise(45000),
      agreedPaise: rupeesToPaise(42000),
      discountPaise: rupeesToPaise(3000),
      advanceMentionedPaise: rupeesToPaise(15000),
      verifiedPaidPaise: rupeesToPaise(15000),
      outstandingPaise: rupeesToPaise(27000),
      currency: 'INR',
      status: 'OVERDUE',
      offerExpiryDate: fmt(-7),
      paymentDueDate: fmt(-3),
      paymentTerms: 'Balance ₹27,000 was due 3 days ago via Razorpay UPI link.',
      additionalPromises: 'Requested GST invoice copy along with UPI link.',
      language: 'Hindi + English',
      transcript: 'Arjun Nair ne executive desk aur chair liya 42,000 mein. 15,000 advance diya, baaki 27,000 teen din mein denge.',
      confidence: 0.93,
      missingFields: [],
      source: 'VOICE',
      voiceJobId: 'vjob_seed_arjun',
      approvedByUid: uid,
      version: 1,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
    setDoc(doc(db, 'merchants', merchantId, 'deals', dealMeera), {
      merchantId,
      ownerUid: uid,
      customerId: custMeera,
      customerName: 'Meera Kulkarni',
      customerPhone: '+91 97412 66301',
      productName: 'Sheesham 6-Seater Dining Table',
      quantity: 1,
      quotedPaise: rupeesToPaise(19500),
      agreedPaise: rupeesToPaise(18500),
      discountPaise: rupeesToPaise(1000),
      advanceMentionedPaise: rupeesToPaise(18500),
      verifiedPaidPaise: rupeesToPaise(18500),
      outstandingPaise: 0,
      currency: 'INR',
      status: 'COMPLETED',
      offerExpiryDate: fmt(-6),
      paymentDueDate: fmt(-5),
      paymentTerms: 'Full UPI settlement verified.',
      additionalPromises: 'Free polish coat included.',
      language: 'Kannada + English',
      transcript: 'Meera madam dining table 18,500 final aaythu. Full UPI payment aagide.',
      confidence: 0.95,
      missingFields: [],
      source: 'VOICE',
      voiceJobId: 'vjob_seed_meera',
      approvedByUid: uid,
      version: 1,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
  ]);

  // Create one scheduled reminder + one promise + one verified payment
  const remId = generateId('rem');
  const payId = generateId('pay');
  const prmId = generateId('prm');

  await Promise.all([
    setDoc(doc(db, 'merchants', merchantId, 'reminders', remId), {
      merchantId,
      ownerUid: uid,
      dealId: dealArjun,
      customerId: custArjun,
      customerName: 'Arjun Nair',
      customerPhone: '+91 99001 44812',
      channel: 'WHATSAPP_MOCK',
      templateName: 'OVERDUE_GENTLE_FOLLOWUP',
      messagePreview:
        'Namaste Arjun ji, gentle follow-up on the ₹27,000 balance for your Solid Oak Executive Desk + Ergonomic Chair (3 days overdue). Please let us know if we should resend the UPI payment link.',
      scheduledFor: fmt(0),
      status: 'SCHEDULED',
      retryCount: 0,
      lastError: '',
      approvedByUid: uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
    setDoc(doc(db, 'merchants', merchantId, 'payments', payId), {
      merchantId,
      ownerUid: uid,
      dealId: dealMeera,
      customerId: custMeera,
      customerName: 'Meera Kulkarni',
      provider: 'MOCK_RAZORPAY',
      providerEventId: `evt_seed_${Date.now().toString(36)}`,
      paymentLinkId: 'plink_mock_meera01',
      paymentLinkUrl: 'https://payback-voice.local/pay/mock/plink_mock_meera01',
      amountPaise: rupeesToPaise(18500),
      currency: 'INR',
      status: 'PAID',
      webhookVerified: false,
      webhookSignature: 'mock_sandbox_hmac_seed',
      paymentMethod: 'UPI',
      expiresAt: fmt(-2),
      settledAt: new Date(Date.now() - 5 * 86400_000).toISOString(),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
    setDoc(doc(db, 'merchants', merchantId, 'promises', prmId), {
      merchantId,
      ownerUid: uid,
      customerId: custPriya,
      dealId: dealPriya,
      customerName: 'Priya Sharma',
      promiseText: 'Promised remaining ₹23,500 via UPI before Monday delivery.',
      promisedDate: fmt(2),
      promisedAmountPaise: rupeesToPaise(23500),
      status: 'OPEN',
      source: 'VOICE_EXTRACTION',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
  ]);

  await appendAuditLog(merchantId, {
    category: 'DEAL',
    action: 'SAMPLE_WORKSPACE_LOADED',
    entityType: 'Merchant',
    entityId: merchantId,
    summary: 'Loaded 3 sample Indian MSME customers, deals, payment ledger record, and overdue reminder.',
  });
}
