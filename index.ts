// Edge Function: admin-users
// Acciones de admin que necesitan la clave service_role (que nunca va en el frontend).
// Deploy:  supabase functions deploy admin-users
import { createClient } from 'npm:@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

const COLORS = ['#FF8FB1', '#7FD8FF', '#B8F28A', '#FFD23F', '#C9B6FF', '#FFB86B', '#5EE6C8', '#FF6B6B'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });

  try {
    const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
      auth: { persistSession: false, autoRefreshToken: false }
    });

    // ¿Quién llama? Tiene que ser el admin.
    const jwt = (req.headers.get('Authorization') || '').replace('Bearer ', '');
    const { data: { user }, error: authErr } = await sb.auth.getUser(jwt);
    if (authErr || !user) return json({ error: 'No autenticado' }, 401);

    const { data: me } = await sb.from('members').select('household_id, is_admin').eq('user_id', user.id).maybeSingle();
    if (!me?.is_admin) return json({ error: 'Solo el admin puede hacer esto' }, 403);
    const hid = me.household_id as string;

    const body = await req.json().catch(() => ({}));
    const action = body.action as string;

    // Comprueba que el usuario objetivo es de la casa del admin
    const ownMember = async (id: string) => {
      const { data } = await sb.from('members').select('*').eq('user_id', id).eq('household_id', hid).maybeSingle();
      if (!data) throw new Error('Ese usuario no es de tu casa');
      return data;
    };

    switch (action) {
      /* ---------- Listar ---------- */
      case 'list': {
        const { data: members, error } = await sb.from('members').select('*').eq('household_id', hid).order('created_at');
        if (error) throw error;
        const { data: exp } = await sb.from('expenses').select('paid_by').eq('household_id', hid);
        const { data: set } = await sb.from('settlements').select('from_user, to_user').eq('household_id', hid);

        const users = await Promise.all(members!.map(async (m) => {
          const { data } = await sb.auth.admin.getUserById(m.user_id);
          const moves = (exp || []).filter(e => e.paid_by === m.user_id).length +
            (set || []).filter(s => s.from_user === m.user_id || s.to_user === m.user_id).length;
          return {
            id: m.user_id,
            name: m.display_name,
            color: m.color,
            is_admin: m.is_admin,
            email: data?.user?.email ?? '',
            last_sign_in_at: data?.user?.last_sign_in_at ?? null,
            moves
          };
        }));
        return json({ users });
      }

      /* ---------- Crear ---------- */
      case 'create': {
        const name = String(body.name || '').trim().slice(0, 20);
        const email = String(body.email || '').trim().toLowerCase();
        const password = String(body.password || '');
        if (!name) throw new Error('Pon un nombre');
        if (!EMAIL_RE.test(email)) throw new Error('Email no válido');
        if (password.length < 6) throw new Error('La contraseña debe tener 6 caracteres o más');

        const { data: hh } = await sb.from('households').select('max_members').eq('id', hid).single();
        const { count } = await sb.from('members').select('*', { count: 'exact', head: true }).eq('household_id', hid);
        if ((count ?? 0) >= hh!.max_members) {
          throw new Error(`La casa está llena (${count}/${hh!.max_members}). Sube el máximo primero.`);
        }

        const { data: created, error } = await sb.auth.admin.createUser({ email, password, email_confirm: true });
        if (error) throw new Error(error.message.includes('already') ? 'Ya existe una cuenta con ese email' : error.message);

        const { error: mErr } = await sb.from('members').insert({
          user_id: created.user.id,
          household_id: hid,
          display_name: name,
          color: COLORS[(count ?? 0) % COLORS.length],
          share_pct: 0
        });
        if (mErr) {
          await sb.auth.admin.deleteUser(created.user.id); // deshacer
          throw mErr;
        }
        await sb.rpc('equalize_shares', { p_household: hid });
        return json({ ok: true, id: created.user.id });
      }

      /* ---------- Editar (nombre, email, contraseña) ---------- */
      case 'update': {
        const id = String(body.id || '');
        await ownMember(id);

        const attrs: Record<string, unknown> = {};
        if (body.email) {
          const email = String(body.email).trim().toLowerCase();
          if (!EMAIL_RE.test(email)) throw new Error('Email no válido');
          attrs.email = email;
          attrs.email_confirm = true;
        }
        if (body.password) {
          if (String(body.password).length < 6) throw new Error('La contraseña debe tener 6 caracteres o más');
          attrs.password = String(body.password);
        }
        if (Object.keys(attrs).length) {
          const { error } = await sb.auth.admin.updateUserById(id, attrs);
          if (error) throw new Error(error.message.includes('already') ? 'Ese email ya lo usa otra cuenta' : error.message);
        }
        if (body.name) {
          const { error } = await sb.from('members')
            .update({ display_name: String(body.name).trim().slice(0, 20) }).eq('user_id', id);
          if (error) throw error;
        }
        return json({ ok: true });
      }

      /* ---------- Borrar ---------- */
      case 'delete': {
        const id = String(body.id || '');
        if (id === user.id) throw new Error('No puedes borrarte a ti mismo');
        await ownMember(id);

        // Borrar sus fotos de tickets
        const { data: withPhoto } = await sb.from('expenses').select('receipt_path')
          .eq('paid_by', id).not('receipt_path', 'is', null);
        const paths = (withPhoto || []).map(e => e.receipt_path as string);
        if (paths.length) await sb.storage.from('tickets').remove(paths);

        const { error } = await sb.auth.admin.deleteUser(id); // en cascada: member, sus gastos y pagos
        if (error) throw error;
        await sb.rpc('equalize_shares', { p_household: hid });
        return json({ ok: true });
      }

      default:
        return json({ error: 'Acción desconocida' }, 400);
    }
  } catch (e) {
    return json({ error: (e as Error).message || String(e) }, 400);
  }
});
