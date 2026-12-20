const Joi = require('joi');
const { AuthEventType } = require('@prisma/client');
const settings = require('../../config/settings');
const empty = Joi.object().default({});
const id = Joi.string().pattern(/^\d+$/);
const uuid = Joi.string().uuid();
const email = Joi.string().trim().email({ tlds: false }).max(100);
const password = Joi.string().min(6).max(50);
const accountKind = Joi.string().valid('LAYPERSON', 'CLERGY', 'CHURCH');
const userStatus = Joi.string().valid('PENDING', 'ACTIVE', 'BLOCKED', 'DELETED');
const profileFields = {
  displayName: Joi.string().trim().min(1).max(192),
  phone: Joi.string().trim().max(20).allow(null, ''),
  address: Joi.string().trim().max(200).allow(null, ''),
  dioceseId: id.allow(null),
  churchName: Joi.string().trim().max(100).allow(null, ''),
  churchAddress: Joi.string().trim().max(200).allow(null, ''),
  supervisorName: Joi.string().trim().max(192).allow(null, ''),
  supervisorPhone: Joi.string().trim().max(20).allow(null, ''),
  socialLinks: Joi.object(),
};
const profile = Joi.object(profileFields);
const requiredText = (max) => Joi.string().trim().min(2).max(max).required();
const requiredSupervisorPhone = Joi.string()
  .trim()
  .max(20)
  .custom((value, helpers) => (value.replace(/\D/g, '').length >= 11 ? value : helpers.error('string.phoneDigits')))
  .required()
  .messages({ 'string.phoneDigits': '{{#label}} должен содержать не менее 11 цифр' });
const laypersonRegistrationProfile = Joi.object({
  ...profileFields,
  displayName: requiredText(192),
}).required();
const clergyRegistrationProfile = Joi.object({
  ...profileFields,
  displayName: requiredText(192),
  dioceseId: id.required(),
  churchName: requiredText(100),
  churchAddress: requiredText(200),
  supervisorName: requiredText(192),
  supervisorPhone: requiredSupervisorPhone,
}).required();
const churchRegistrationProfile = Joi.object({
  ...profileFields,
  dioceseId: id.required(),
  churchName: requiredText(100),
  churchAddress: requiredText(200),
  supervisorName: requiredText(192),
}).required();
const registrationProfile = Joi.alternatives().conditional('accountKind', {
  switch: [
    { is: 'LAYPERSON', then: laypersonRegistrationProfile },
    { is: 'CLERGY', then: clergyRegistrationProfile },
    { is: 'CHURCH', then: churchRegistrationProfile },
  ],
});
const oauthRegistrationProfile = Joi.alternatives()
  .conditional('accountKind', {
    switch: [
      { is: 'LAYPERSON', then: profile.default({}) },
      {
        is: 'CLERGY',
        then: Joi.object({
          ...profileFields,
          dioceseId: id.required(),
          churchName: requiredText(100),
          churchAddress: requiredText(200),
          supervisorName: requiredText(192),
          supervisorPhone: requiredSupervisorPhone,
        }).required(),
      },
      {
        is: 'CHURCH',
        then: Joi.object({
          ...profileFields,
          dioceseId: id.required(),
          churchName: requiredText(100),
          churchAddress: requiredText(200),
          supervisorName: requiredText(192),
        }).required(),
      },
    ],
  })
  .default({});
const consent = Joi.object({
  documentCode: Joi.string().trim().max(64).required(),
  documentVersion: Joi.string().trim().max(64).required(),
  metadata: Joi.object(),
});
const pagination = {
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(100).default(20),
};
const schema = (body = empty, params = empty, query = empty) => Joi.object({ body, params, query });

module.exports = {
  register: schema(
    Joi.object({
      email: email.required(),
      password: password.required(),
      passwordConfirmation: Joi.any().valid(Joi.ref('password')).required(),
      accountKind: accountKind.required(),
      profile: registrationProfile,
      consents: Joi.array().items(consent).min(1).required(),
      website: Joi.string().allow('').max(0).default(''),
    }),
  ),
  emailOnly: schema(Joi.object({ email: email.required() })),
  token: schema(Joi.object({ token: Joi.string().min(20).max(1024).required() })),
  login: schema(
    Joi.object({
      email: email.required(),
      password: Joi.string().max(128).required(),
      deviceName: Joi.string().max(150),
      clientType: Joi.string().max(32).default('web'),
    }),
  ),
  resetPassword: schema(
    Joi.object({ token: Joi.string().min(20).max(1024).required(), password: password.required() }),
  ),
  changePassword: schema(
    Joi.object({ currentPassword: Joi.string().max(128).required(), newPassword: password.required() }),
  ),
  profilePatch: schema(profile.min(1)),
  preferencesPatch: schema(
    Joi.object({
      notificationsEnabled: Joi.boolean(),
      locale: Joi.string().max(16),
      timezone: Joi.string().max(64),
    }).min(1),
  ),
  emailChange: schema(Joi.object({ email: email.required() })),
  consentCreate: schema(consent),
  consentId: schema(empty, Joi.object({ consentId: id.required() })),
  sessionId: schema(empty, Joi.object({ sessionId: uuid.required() })),
  avatarUpload: schema(
    Joi.object({
      fileName: Joi.string().max(255).required(),
      contentType: Joi.string()
        .valid(...settings.avatar.allowedContentTypes)
        .required(),
      size: Joi.number().integer().min(1).max(settings.avatar.maxBytes).required(),
    }),
  ),
  avatarSet: schema(Joi.object({ uploadId: uuid.required() })),
  reviewResubmit: schema(Joi.object({ profile: profile.min(1) }).default({})),
  provider: schema(empty, Joi.object({ provider: Joi.string().valid('vk', 'yandex').required() })),
  oauthStart: schema(
    empty,
    Joi.object({ provider: Joi.string().valid('vk', 'yandex').required() }),
    Joi.object({ returnUrl: Joi.string().uri(), mode: Joi.string().valid('login').default('login') }),
  ),
  oauthCallback: schema(
    empty,
    Joi.object({ provider: Joi.string().valid('vk', 'yandex').required() }),
    Joi.object({ code: Joi.string().required(), state: Joi.string().required(), device_id: Joi.string().max(255) }),
  ),
  oauthExchange: schema(
    Joi.object({
      flowCode: Joi.string().required(),
      deviceName: Joi.string().max(150),
      clientType: Joi.string().max(32).default('web'),
    }),
  ),
  oauthRegistrationContext: schema(Joi.object({ flowToken: Joi.string().required() })),
  oauthComplete: schema(
    Joi.object({
      flowToken: Joi.string().required(),
      email: email,
      accountKind: accountKind.required(),
      profile: oauthRegistrationProfile,
      consents: Joi.array().items(consent).min(1).required(),
      deviceName: Joi.string().max(150),
      clientType: Joi.string().max(32).default('web'),
    }),
  ),
  userId: schema(empty, Joi.object({ userId: id.required() })),
  userSession: schema(empty, Joi.object({ userId: id.required(), sessionId: uuid.required() })),
  adminUsers: schema(
    empty,
    empty,
    Joi.object({
      ...pagination,
      status: userStatus,
      accountKind,
      role: Joi.string().max(64),
      email: Joi.string().max(320),
      displayName: Joi.string().max(192),
      reviewStatus: Joi.string().valid('NOT_REQUIRED', 'PENDING', 'APPROVED', 'REJECTED'),
      createdFrom: Joi.date().iso(),
      createdTo: Joi.date().iso(),
      sort: Joi.string().valid('createdAt', 'lastLoginAt', 'email', 'displayName').default('createdAt'),
      order: Joi.string().valid('asc', 'desc').default('desc'),
    }),
  ),
  adminCreateUser: schema(
    Joi.object({
      email: email.required(),
      accountKind: accountKind.required(),
      profile: registrationProfile,
      preferences: Joi.object({
        notificationsEnabled: Joi.boolean(),
        locale: Joi.string().max(16),
        timezone: Joi.string().max(64),
      }),
    }),
  ),
  adminUpdateUser: schema(
    Joi.object({ accountKind, profile: profile.min(1) }).min(1),
    Joi.object({ userId: id.required() }),
  ),
  statusChange: schema(
    Joi.object({ status: userStatus.required(), reason: Joi.string().trim().min(3).max(2000).required() }),
    Joi.object({ userId: id.required() }),
  ),
  reason: schema(
    Joi.object({ reason: Joi.string().trim().min(3).max(2000).required() }),
    Joi.object({ userId: id.required() }),
  ),
  reviews: schema(
    empty,
    empty,
    Joi.object({
      ...pagination,
      status: Joi.string().valid('NOT_REQUIRED', 'PENDING', 'APPROVED', 'REJECTED'),
      accountKind,
    }),
  ),
  reviewId: schema(empty, Joi.object({ reviewId: id.required() })),
  reviewDecision: schema(
    Joi.object({
      decision: Joi.string().valid('APPROVE', 'REJECT').required(),
      reason: Joi.string().trim().min(3).max(2000).required(),
    }),
    Joi.object({ reviewId: id.required() }),
  ),
  roleId: schema(empty, Joi.object({ roleId: id.required() })),
  permissionId: schema(empty, Joi.object({ permissionId: id.required() })),
  roleCreate: schema(
    Joi.object({
      code: Joi.string()
        .pattern(/^[a-z][a-z0-9_.-]{1,63}$/)
        .required(),
      name: Joi.string().max(150).required(),
      description: Joi.string().max(2000).allow(null, ''),
    }),
  ),
  rolePatch: schema(
    Joi.object({
      name: Joi.string().max(150),
      description: Joi.string().max(2000).allow(null, ''),
      isActive: Joi.boolean(),
    }).min(1),
    Joi.object({ roleId: id.required() }),
  ),
  permissionCreate: schema(
    Joi.object({
      code: Joi.string()
        .pattern(/^[a-z][a-z0-9_.-]{1,127}$/)
        .required(),
      name: Joi.string().max(150).required(),
      description: Joi.string().max(2000).allow(null, ''),
    }),
  ),
  permissionPatch: schema(
    Joi.object({ name: Joi.string().max(150), description: Joi.string().max(2000).allow(null, '') }).min(1),
    Joi.object({ permissionId: id.required() }),
  ),
  rolePermissions: schema(
    Joi.object({ permissionIds: Joi.array().items(id).unique().required() }),
    Joi.object({ roleId: id.required() }),
  ),
  grantRole: schema(
    Joi.object({ roleId: id.required(), expiresAt: Joi.date().iso().greater('now') }),
    Joi.object({ userId: id.required() }),
  ),
  revokeRole: schema(
    Joi.object({ reason: Joi.string().trim().min(3).max(2000).required() }),
    Joi.object({ userId: id.required(), roleId: id.required() }),
  ),
  dioceseId: schema(empty, Joi.object({ dioceseId: id.required() })),
  dioceseCreate: schema(Joi.object({ name: Joi.string().trim().min(2).max(150).required() })),
  diocesePatch: schema(
    Joi.object({ name: Joi.string().trim().min(2).max(150), isActive: Joi.boolean() }).min(1),
    Joi.object({ dioceseId: id.required() }),
  ),
  authEvents: schema(
    empty,
    empty,
    Joi.object({
      ...pagination,
      userId: id,
      actorUserId: id,
      sessionId: uuid,
      eventType: Joi.string().valid(...Object.values(AuthEventType)),
      success: Joi.boolean(),
      ipAddress: Joi.string().ip(),
      createdFrom: Joi.date().iso(),
      createdTo: Joi.date().iso(),
    }),
  ),
  eventId: schema(empty, Joi.object({ eventId: id.required() })),
  introspect: schema(Joi.object({ token: Joi.string().required() })),
  batchContext: schema(Joi.object({ userIds: Joi.array().items(id).min(1).max(100).unique().required() })),
  communityFounders: schema(
    empty,
    empty,
    Joi.object({ q: Joi.string().trim().min(1).max(100).required(), after: id.max(19) }),
  ),
  prayerReviewers: schema(
    empty,
    empty,
    Joi.object({ ...pagination, q: Joi.string().trim().max(150), dioceseId: id, accountKind }),
  ),
};
