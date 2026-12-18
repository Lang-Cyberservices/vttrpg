import { hash, verify } from '@node-rs/argon2';

// Parâmetros recomendados pela OWASP para argon2id (19 MiB, 2 iterações).
const OPTIONS = { memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

export function hashPassword(password: string): Promise<string> {
  return hash(password, OPTIONS);
}

export async function verifyPassword(hashed: string, password: string): Promise<boolean> {
  try {
    return await verify(hashed, password);
  } catch {
    return false; // hash inválido (ex.: usuário de seed sem senha)
  }
}
