import { createRouter, createWebHistory } from 'vue-router';
import { useAuthStore } from './stores/auth.js';

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', name: 'campaigns', component: () => import('./views/CampaignsView.vue') },
    {
      path: '/login',
      name: 'login',
      component: () => import('./views/LoginView.vue'),
      meta: { public: true },
    },
    {
      path: '/register',
      name: 'register',
      component: () => import('./views/RegisterView.vue'),
      meta: { public: true },
    },
    {
      path: '/campaigns/:id',
      name: 'campaign',
      component: () => import('./views/CampaignView.vue'),
      props: (r) => ({ id: Number(r.params.id) }),
    },
    { path: '/account', name: 'account', component: () => import('./views/AccountView.vue') },
    {
      path: '/admin',
      name: 'admin',
      component: () => import('./views/AdminView.vue'),
      meta: { admin: true },
    },
    {
      path: '/join/:code',
      name: 'join',
      component: () => import('./views/JoinView.vue'),
      props: true,
    },
    {
      path: '/play/:id',
      name: 'play',
      component: () => import('./views/TableView.vue'),
      props: (r) => ({ id: Number(r.params.id) }),
      meta: { fullscreen: true },
    },
    {
      path: '/status',
      name: 'status',
      component: () => import('./views/HomeView.vue'),
      meta: { public: true },
    },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
});

router.beforeEach(async (to) => {
  const auth = useAuthStore();
  if (!auth.loaded) await auth.load().catch(() => undefined);
  if (!to.meta.public && !auth.user) {
    return { name: 'login', query: { next: to.fullPath } };
  }
  if ((to.name === 'login' || to.name === 'register') && auth.user) return { name: 'campaigns' };
  if (to.meta.admin && !auth.user?.isAdmin) return { name: 'campaigns' };
  return true;
});
