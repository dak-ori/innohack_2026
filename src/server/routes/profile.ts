import { ensureSelf, userRoute } from '../http/router.ts';
import { getUser, updateProfile } from '../services/users.ts';

export const profileRoutes = [
  userRoute('GET', '/api/users/:id/profile', (c) => {
    ensureSelf(c, c.params.id ?? '');
    return { user: getUser(c.app, c.session.userId) };
  }),
  userRoute('PUT', '/api/users/:id/profile', (c) => {
    ensureSelf(c, c.params.id ?? '');
    return { user: updateProfile(c.app, c.session.userId, c.body) };
  }),
];
