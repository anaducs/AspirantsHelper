import { API_PREFIX } from '../../../shared/constants/platform.js';
import { profileFieldsSchema } from '../auth/routes.js';
import { buildCsrfGuard, requireUser } from '../auth/middleware.js';

export async function registerProfileRoutes(app, { config, identityRepo }) {
  const csrfGuard = buildCsrfGuard(config);

  app.get(`${API_PREFIX}/profile`, { preHandler: [requireUser] }, async (request, reply) => {
    const profile = await identityRepo.findUserWithProfileById(request.actor.userId);
    if (!profile) {
      reply.code(404);
      return { error: 'PROFILE_NOT_FOUND', message: 'User profile not found.' };
    }
    return { profile };
  });

  const updateHandler = async (request, reply) => {
    const parsed = profileFieldsSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      reply.code(400);
      return {
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ')
      };
    }

    const updated = await identityRepo.upsertProfile(request.actor.userId, parsed.data);
    if (!updated) {
      reply.code(404);
      return { error: 'PROFILE_NOT_FOUND', message: 'User profile not found.' };
    }
    return { profile: updated };
  };

  app.patch(`${API_PREFIX}/profile`, { preHandler: [requireUser, csrfGuard] }, updateHandler);
  app.put(`${API_PREFIX}/profile`, { preHandler: [requireUser, csrfGuard] }, updateHandler);

  app.delete(
    `${API_PREFIX}/profile`,
    { preHandler: [requireUser, csrfGuard] },
    async (request, reply) => {
      const cleared = await identityRepo.clearProfile(request.actor.userId);
      if (!cleared) {
        reply.code(404);
        return { error: 'PROFILE_NOT_FOUND', message: 'User profile not found.' };
      }
      return { profile: cleared, cleared: true };
    }
  );
}
