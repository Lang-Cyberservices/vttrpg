import { defineStore } from 'pinia';
import { ref } from 'vue';
import type { LoginInput, RegisterInput, UserDto } from '@vttrpg/shared';
import { ApiError, http } from '../api/http.js';

export const useAuthStore = defineStore('auth', () => {
  const user = ref<UserDto | null>(null);
  const loaded = ref(false);

  async function load(): Promise<void> {
    try {
      user.value = (await http.get<{ user: UserDto }>('/auth/me')).user;
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 401)) throw err;
      user.value = null;
    } finally {
      loaded.value = true;
    }
  }

  async function login(input: LoginInput): Promise<void> {
    user.value = (await http.post<{ user: UserDto }>('/auth/login', input)).user;
  }

  async function register(input: RegisterInput): Promise<void> {
    user.value = (await http.post<{ user: UserDto }>('/auth/register', input)).user;
  }

  async function logout(): Promise<void> {
    await http.post('/auth/logout');
    user.value = null;
  }

  return { user, loaded, load, login, register, logout };
});
