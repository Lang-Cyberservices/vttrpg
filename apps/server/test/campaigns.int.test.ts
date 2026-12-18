import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { registerUser, startTestServer, type TestServer } from './helpers.js';

// PNG 2x3 válido (gerado uma vez; só os bytes importam).
export const PNG_2x3 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAYAAAC56t6BAAAAEUlEQVR4nGP4z8DwH4QZMBgAoXkL9U3EmgcAAAAASUVORK5CYII=',
  'base64',
);

export function pngForm(buffer = PNG_2x3, name = 'mapa.png'): FormData {
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: 'image/png' }), name);
  return form;
}

describe('campanhas, convites e assets', () => {
  let server: TestServer;
  beforeAll(async () => {
    server = await startTestServer();
  });
  afterAll(() => server?.close());

  it('criar campanha torna o criador mestre (RN-010)', async () => {
    const gm = await registerUser(server.baseUrl, 'Mestre');
    const res = await gm.post('/campaigns', {
      name: 'A Mina Perdida',
      description: 'Uma aventura',
    });
    expect(res.status).toBe(201);
    expect(res.body.campaign).toMatchObject({
      name: 'A Mina Perdida',
      myRole: 'gm',
      status: 'active',
      systemId: 'simple',
      members: [{ userId: gm.userId, role: 'gm' }],
    });
    const list = await gm.get('/campaigns');
    expect(list.body.campaigns).toHaveLength(1);
  });

  it('quem não participa recebe 404, não 403', async () => {
    const gm = await registerUser(server.baseUrl, 'Mestre');
    const stranger = await registerUser(server.baseUrl, 'Estranho');
    const { body } = await gm.post('/campaigns', { name: 'Secreta' });
    expect((await stranger.get(`/campaigns/${body.campaign.id}`)).status).toBe(404);
    expect((await stranger.get('/campaigns')).body.campaigns).toEqual([]);
  });

  it('edição usa versão otimista (RNF-005)', async () => {
    const gm = await registerUser(server.baseUrl, 'Mestre');
    const { body } = await gm.post('/campaigns', { name: 'V1' });
    const id = body.campaign.id;
    const ok = await gm.patch(`/campaigns/${id}`, { version: 1, name: 'V2' });
    expect(ok.status).toBe(200);
    expect(ok.body.campaign).toMatchObject({ name: 'V2', version: 2 });
    const stale = await gm.patch(`/campaigns/${id}`, { version: 1, name: 'V3' });
    expect(stale.status).toBe(409);
    expect(stale.body.details.current.name).toBe('V2');
  });

  describe('convites (RN-012)', () => {
    it('fluxo completo: criar, prever, aceitar, ver como jogador', async () => {
      const gm = await registerUser(server.baseUrl, 'Mestre');
      const player = await registerUser(server.baseUrl, 'Jogador');
      const { body } = await gm.post('/campaigns', { name: 'Convites' });
      const id = body.campaign.id;

      const inv = await gm.post(`/campaigns/${id}/invites`, { maxUses: 1, expiresInHours: 24 });
      expect(inv.status).toBe(201);
      const code: string = inv.body.invite.code;
      expect(code).toMatch(/^[A-Z2-9]{10}$/);

      const preview = await player.get(`/invites/${code.toLowerCase()}`);
      expect(preview.body.invite).toMatchObject({
        campaignName: 'Convites',
        valid: true,
        alreadyMember: false,
      });

      const accept = await player.post(`/invites/${code}/accept`);
      expect(accept.body).toEqual({ campaignId: id, role: 'player' });
      expect((await player.get(`/campaigns/${id}`)).body.campaign.myRole).toBe('player');

      // Esgotado para um terceiro
      const other = await registerUser(server.baseUrl, 'Outro');
      expect((await other.get(`/invites/${code}`)).body.invite).toMatchObject({
        valid: false,
        reason: 'exhausted',
      });
      const denied = await other.post(`/invites/${code}/accept`);
      expect(denied.status).toBe(410);
      expect(denied.body.details.reason).toBe('exhausted');

      // Aceitar de novo (já membro) não gasta uso nem dá erro
      expect((await player.post(`/invites/${code}/accept`)).status).toBe(200);
    });

    it('convite revogado, campanha bloqueada e jogador sem permissão', async () => {
      const gm = await registerUser(server.baseUrl, 'Mestre');
      const p1 = await registerUser(server.baseUrl, 'Jogador');
      const p2 = await registerUser(server.baseUrl, 'Jogador');
      const { body } = await gm.post('/campaigns', { name: 'Fechada' });
      const id = body.campaign.id;
      const inv = (await gm.post(`/campaigns/${id}/invites`, {})).body.invite;

      // Bloqueada para novos participantes (RN-013)
      await gm.patch(`/campaigns/${id}`, { version: 1, status: 'locked' });
      expect((await p1.post(`/invites/${inv.code}/accept`)).status).toBe(410);
      await gm.patch(`/campaigns/${id}`, { version: 2, status: 'active' });
      expect((await p1.post(`/invites/${inv.code}/accept`)).status).toBe(200);

      // Jogador não cria convite
      expect((await p1.post(`/campaigns/${id}/invites`, {})).status).toBe(403);

      await gm.del(`/campaigns/${id}/invites/${inv.id}`);
      const revoked = await p2.post(`/invites/${inv.code}/accept`);
      expect(revoked.status).toBe(410);
      expect(revoked.body.details.reason).toBe('revoked');
    });

    it('papéis: mestre promove e remove; dono não pode ser rebaixado', async () => {
      const gm = await registerUser(server.baseUrl, 'Mestre');
      const p = await registerUser(server.baseUrl, 'Jogador');
      const { body } = await gm.post('/campaigns', { name: 'Papéis' });
      const id = body.campaign.id;
      const inv = (await gm.post(`/campaigns/${id}/invites`, { role: 'observer' })).body.invite;
      expect((await p.post(`/invites/${inv.code}/accept`)).body.role).toBe('observer');

      const promoted = await gm.patch(`/campaigns/${id}/members/${p.userId}`, { role: 'gm' });
      expect(promoted.body.members.find((m: any) => m.userId === p.userId).role).toBe('gm');
      expect(
        (await p.patch(`/campaigns/${id}/members/${gm.userId}`, { role: 'player' })).status,
      ).toBe(400);
      expect((await gm.del(`/campaigns/${id}/members/${p.userId}`)).status).toBe(200);
      expect((await p.get(`/campaigns/${id}`)).status).toBe(404);
    });
  });

  describe('assets', () => {
    it('upload detecta o tipo pelo conteúdo e só membros baixam', async () => {
      const gm = await registerUser(server.baseUrl, 'Mestre');
      const stranger = await registerUser(server.baseUrl, 'Estranho');
      const { body } = await gm.post('/campaigns', { name: 'Assets' });
      const id = body.campaign.id;

      const up = await gm.request('POST', `/campaigns/${id}/assets`, pngForm());
      expect(up.status).toBe(201);
      expect(up.body.asset).toMatchObject({
        mime: 'image/png',
        width: 2,
        height: 3,
        name: 'mapa.png',
      });

      const res = await fetch(server.baseUrl + `/assets/${up.body.asset.id}`, {
        headers: { cookie: gm.cookie },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('image/png');
      expect(Buffer.from(await res.arrayBuffer()).equals(PNG_2x3)).toBe(true);

      expect((await stranger.get(`/assets/${up.body.asset.id}`)).status).toBe(404);
      expect((await gm.get(`/campaigns/${id}/assets`)).body.assets).toHaveLength(1);
    });

    it('rejeita arquivo que não é imagem, mesmo com nome .png', async () => {
      const gm = await registerUser(server.baseUrl, 'Mestre');
      const { body } = await gm.post('/campaigns', { name: 'Assets 2' });
      const fake = pngForm(Buffer.from('<svg onload="alert(1)"></svg>'), 'mapa.png');
      const res = await gm.request('POST', `/campaigns/${body.campaign.id}/assets`, fake);
      expect(res.status).toBe(400);
    });

    it('campanha arquivada é somente leitura', async () => {
      const gm = await registerUser(server.baseUrl, 'Mestre');
      const { body } = await gm.post('/campaigns', { name: 'Arquivada' });
      await gm.patch(`/campaigns/${body.campaign.id}`, { version: 1, status: 'archived' });
      const res = await gm.request('POST', `/campaigns/${body.campaign.id}/assets`, pngForm());
      expect(res.status).toBe(423);
    });
  });
});
