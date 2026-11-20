// src/controllers/submissionController.js  — v10 (PAR flow + Master Data)
// Fix v9 : total qty × harga, km_pengajuan tersimpan (submission & per-item)
// Fitur v10: kategori_biaya per item + auto-register plat ke master vehicles
// Fitur v18: diskon nominal per item — total = (qty × harga) − diskon
// Fitur v15: penanda is_umum (PR barang kantor/GA) — tanpa kendaraan/KM,
//            tidak auto-register ke master kendaraan
const supabase = require('../../config/supabase');
const { v4: uuidv4 } = require('uuid');
const { sendEmailToRole, sendEmailToUser, emailTemplates } = require('../utils/emailService');
const { autoRegisterVehicle } = require('./vehicleController');
const { isPph23Wajib } = require('./jenisController');
const { logAudit } = require('../utils/auditLogger');
const workflow = require('../utils/workflow');

// Helper: cek apakah user adalah Kepala Operasional
const isKepalaOp = (user) => user?.jabatan === 'Kepala Operasional';

// ── HRGA: verifikasi & approval khusus jenis pembelian Beban Dana Sosial ──
const DANA_SOSIAL = 'Beban Dana Sosial';
const isHRGA = (user) => user?.jabatan === 'HRGA';
const bolehHRGA = (user, jenis) => isHRGA(user) && jenis === DANA_SOSIAL;

// Tanggal "mulai menunggu" pada TAHAP AKTIF saat ini (bukan selalu sejak dibuat):
// - Disetujui  → sejak disetujui (approval_at), supaya yang baru di-approve tak langsung dicap telat
// - hasil revisi (status balik ke antrean) → sejak revisi dikirim balik (revisi_selesai_at)
// - selain itu → sejak dibuat (tanggal)
// Mencegah pengajuan lama yang direvisi terbaca "66 hari" padahal baru masuk antrean lagi.
const waitingSince = (s) => {
  if (s.status === 'Disetujui' && s.approval_at) return s.approval_at;
  if (s.revisi_selesai_at && new Date(s.revisi_selesai_at) > new Date(s.tanggal)) return s.revisi_selesai_at;
  return s.tanggal;
};

// ── Helper notif ───────────────────────────────────────────────────
async function notifyRole(role, submissionId, type, message) {
  const { data: users } = await supabase
    .from('users').select('id').eq('role', role).eq('is_active', true);
  if (!users?.length) return;
  await supabase.from('notifications').insert(
    users.map(u => ({ id: uuidv4(), user_id: u.id, submission_id: submissionId, type, message, is_read: false }))
  );
  require('../utils/pushService').sendPushToRole(role, { body: message, submissionId }).catch(() => {});
}

async function notifyUser(userId, submissionId, type, message) {
  if (!userId) return;
  await supabase.from('notifications').insert({
    id: uuidv4(), user_id: userId, submission_id: submissionId, type, message, is_read: false
  });
  require('../utils/pushService').sendPushToUser(userId, { body: message, submissionId }).catch(() => {});
}

// Notif khusus Kepala Operasional (cari berdasarkan jabatan)
async function notifyKepalaOp(submissionId, type, message) {
  const { data: users } = await supabase
    .from('users').select('id').eq('jabatan', 'Kepala Operasional').eq('is_active', true);
  if (!users?.length) return;
  await supabase.from('notifications').insert(
    users.map(u => ({ id: uuidv4(), user_id: u.id, submission_id: submissionId, type, message, is_read: false }))
  );
  require('../utils/pushService').sendPushToJabatan('Kepala Operasional', { body: message, submissionId }).catch(() => {});
}

// Email ke Kepala Operasional
// Notif khusus HRGA (cari berdasarkan jabatan)
async function notifyHRGA(submissionId, type, message) {
  const { data: users } = await supabase
    .from('users').select('id').eq('jabatan', 'HRGA').eq('is_active', true);
  for (const u of (users || [])) await notifyUser(u.id, submissionId, type, message);
}

async function sendEmailToHRGA({ subject, message, nomor, submissionId, type }) {
  try {
    const { data: users } = await supabase.from('users').select('email')
      .eq('jabatan', 'HRGA').eq('is_active', true).eq('email_notif', true);
    const { sendEmail } = require('../utils/emailService');
    await Promise.all((users || []).filter(u => u.email).map(u =>
      sendEmail({ to: u.email, subject, message, nomor, submissionId, type })
    ));
  } catch (e) { console.error('[sendEmailToHRGA]', e.message); }
}

async function sendEmailToKepalaOp({ subject, message, nomor, submissionId, type }) {
  try {
    const { data: users } = await supabase
      .from('users').select('email, email_notif')
      .eq('jabatan', 'Kepala Operasional').eq('is_active', true).eq('email_notif', true);
    if (!users?.length) return;
    const { sendEmail } = require('../utils/emailService');
    await Promise.allSettled(
      users.filter(u => u.email).map(u =>
        sendEmail({ to: u.email, subject, message, nomor, submissionId, type })
      )
    );
  } catch (err) { console.error('[email/kepalaOp]', err.message); }
}

// Dispatch notif/email ke aktor alur. 'Verifikator'/'Approval' → role,
// 'Kepala Operasional'/'HRGA' → jabatan. Dipakai saat pengajuan dibuat/diteruskan.
async function notifyActor(actor, submissionId, type, message) {
  if (actor === 'Kepala Operasional') return notifyKepalaOp(submissionId, type, message);
  if (actor === 'HRGA')               return notifyHRGA(submissionId, type, message);
  return notifyRole(actor, submissionId, type, message);
}
function sendEmailToActor(actor, payload) {
  if (actor === 'Kepala Operasional') return sendEmailToKepalaOp(payload);
  if (actor === 'HRGA')               return sendEmailToHRGA(payload);
  return sendEmailToRole(actor, payload);
}

// ── GET /api/submissions/stats ─────────────────────────────────────
async function stats(req, res) {
  try {
    let base = supabase.from('submissions').select('status, tanggal, jumlah_bayar, ditutup_at, nota_url', { count: 'exact' });
    if (req.user.role === 'Operasional' && !isKepalaOp(req.user))
      base = isHRGA(req.user)
        ? base.or(`pemohon_id.eq.${req.user.id},jenis_pembelian.eq."${DANA_SOSIAL}"`)
        : base.eq('pemohon_id', req.user.id);
    const { data } = await base;
    const today = new Date().toDateString();
    const result = {
      total:               data.length,
      today:               data.filter(s => new Date(s.tanggal).toDateString() === today).length,
      menunggu_verifikasi: data.filter(s => s.status === 'Menunggu Verifikasi').length,
      terverifikasi:       data.filter(s => s.status === 'Terverifikasi').length,
      disetujui:           data.filter(s => s.status === 'Disetujui').length,
      ditolak:             data.filter(s => s.status === 'Ditolak').length,
      dibatalkan:          data.filter(s => s.status === 'Dibatalkan').length,
      selesai:             data.filter(s => s.status === 'Selesai').length,
      belum_dibayar:       data.filter(s => s.status === 'Disetujui' && !(Number(s.jumlah_bayar) > 0)).length,
      sudah_dibayar_belum_nota: data.filter(s => s.status === 'Disetujui' && Number(s.jumlah_bayar) > 0 && !(s.nota_url && s.nota_url.trim())).length,
    };
    // Prefilter kasar: tanggal dibuat > 3 hari (ambang modal "> 3 Hari"). Aman karena
    // waiting_since selalu >= tanggal, jadi item yang dibuat < 3 hari pasti belum telat.
    const threeDaysAgo = new Date(Date.now() - 3 * 86400000).toISOString();
    let alertQuery = supabase.from('submissions')
      .select('id, nomor_pengajuan, tanggal, status, approval_at, revisi_selesai_at')
      .in('status', ['Menunggu Verifikasi', 'Terverifikasi'])
      .lt('tanggal', threeDaysAgo);
    if (req.user.role === 'Operasional' && !isKepalaOp(req.user))
      alertQuery = isHRGA(req.user)
        ? alertQuery.or(`pemohon_id.eq.${req.user.id},jenis_pembelian.eq."${DANA_SOSIAL}"`)
        : alertQuery.eq('pemohon_id', req.user.id);
    const { data: alerts } = await alertQuery;
    // Umur dihitung sejak TAHAP AKTIF (revisi mereset jam), lalu saring yang benar2 >= 3 hari.
    result.alerts = (alerts || [])
      .map(a => {
        const since = waitingSince(a);
        return {
          id: a.id, nomor_pengajuan: a.nomor_pengajuan,
          tanggal: a.tanggal, waiting_since: since,
          days: Math.floor((Date.now() - new Date(since).getTime()) / 86400000),
        };
      })
      .filter(a => a.days >= 3)
      .sort((x, y) => y.days - x.days);
    // Card Request Pembayaran (Admin/Verifikator/Approval): request pembayaran langsung.
    // v33: mencakup request AWAL (belum dibayar) DAN request KEKURANGAN (sudah dibayar tapi
    // jumlah_bayar < total_harga akibat revisi harga naik). Filter dilakukan di JS
    // karena Supabase tak bisa membandingkan dua kolom langsung di query.
    // v36: begitu DP tercatat (jumlah_dp > 0), pengajuan KELUAR dari sini dan beralih ke
    // kartu Request Pelunasan — supaya tidak muncul ganda di dua kartu sekaligus.
    if (['Admin', 'Verifikator', 'Approval'].includes(req.user.role)) {
      const { data: reqs } = await supabase.from('submissions')
        .select('id, nomor_pengajuan, bayar_diminta_at, tanggal_bayar, jumlah_dp, jumlah_bayar, total_harga')
        .not('bayar_diminta_at', 'is', null)
        .eq('status', 'Disetujui')
        .order('bayar_diminta_at', { ascending: true })
        .limit(50);
      result.payment_requests = (reqs || [])
        .filter(s => {
          const dp    = Number(s.jumlah_dp)    || 0;
          const bayar = Number(s.jumlah_bayar) || 0;
          const total = Number(s.total_harga)  || 0;
          if (dp > 0) return false;                 // sudah masuk alur DP → ditangani kartu Request Pelunasan
          return !s.tanggal_bayar || bayar < total; // belum dibayar, atau kurang bayar (kekurangan v33)
        })
        .slice(0, 20)
        .map(({ id, nomor_pengajuan, bayar_diminta_at }) => ({ id, nomor_pengajuan, bayar_diminta_at }));
    }

    // Card Request Pelunasan (Admin/Verifikator/Approval): pemohon minta pelunasan sisa DP.
    if (['Admin', 'Verifikator', 'Approval'].includes(req.user.role)) {
      const { data: plns } = await supabase.from('submissions')
        .select('id, nomor_pengajuan, pelunasan_diminta_at, total_harga, jumlah_dp, jumlah_bayar')
        .not('pelunasan_diminta_at', 'is', null)
        .eq('status', 'Disetujui')
        .order('pelunasan_diminta_at', { ascending: true })
        .limit(50);
      result.pelunasan_requests = (plns || [])
        .filter(s => ((Number(s.total_harga) || 0) - ((Number(s.jumlah_dp) || 0) + (Number(s.jumlah_bayar) || 0))) > 0)
        .slice(0, 20)
        .map(({ id, nomor_pengajuan, pelunasan_diminta_at }) => ({ id, nomor_pengajuan, pelunasan_diminta_at }));
    }

    // Card Request Revisi: usulan revisi dari pemohon, ditujukan ke AKTOR alur pengajuan itu
    // (PR → Verifikator/Approval; PAR → Kepala Operasional; sesuai Master Alur per cabang).
    // Admin lihat semua. Hilang otomatis saat status keluar dari daftar aktif (mis. Perlu Revisi).
    const bisaLihatRevisi = ['Admin', 'Verifikator', 'Approval'].includes(req.user.role)
      || isKepalaOp(req.user) || isHRGA(req.user);
    if (bisaLihatRevisi) {
      const { data: rreqs } = await supabase.from('submissions')
        .select('id, nomor_pengajuan, usul_revisi_at, usul_revisi_alasan, cabang_manual, type, jenis_pembelian')
        .not('usul_revisi_at', 'is', null)
        .in('status', ['Menunggu Verifikasi', 'Terverifikasi', 'Disetujui'])
        .order('usul_revisi_at', { ascending: true })
        .limit(50);
      let rows = rreqs || [];
      if (req.user.role !== 'Admin') {
        // Cocokkan tiap pengajuan ke alurnya; tampilkan hanya bila user ini aktor verifikasi/approval-nya.
        const flowCache = new Map();
        const getFlow = async (cab, type) => {
          const key = `${cab}||${type}`;
          if (!flowCache.has(key)) flowCache.set(key, await workflow.resolveFlow(cab, type));
          return flowCache.get(key);
        };
        const cocok = [];
        for (const s of rows) {
          const flow = await getFlow(s.cabang_manual, s.type);
          if (workflow.canVerify(req.user, flow, s.jenis_pembelian)
           || workflow.canApprove(req.user, flow, s.jenis_pembelian)) cocok.push(s);
        }
        rows = cocok;
      }
      result.revisi_requests = rows.slice(0, 20)
        .map(({ id, nomor_pengajuan, usul_revisi_at, usul_revisi_alasan }) =>
          ({ id, nomor_pengajuan, usul_revisi_at, usul_revisi_alasan }));
    }

    // Card Request Verifikasi (khusus Verifikator): hilang otomatis saat diverifikasi/dibatalkan
    if (req.user.role === 'Verifikator') {
      const { data: vreqs } = await supabase.from('submissions')
        .select('id, nomor_pengajuan, verif_diminta_at')
        .not('verif_diminta_at', 'is', null)
        .eq('status', 'Menunggu Verifikasi')
        .order('verif_diminta_at', { ascending: true })
        .limit(20);
      result.verification_requests = vreqs || [];
    }

    res.json(result);
  } catch (err) {
    res.status(500).json({ error: 'Gagal mengambil statistik' });
  }
}

// ── GET /api/submissions/calendar?from=YYYY-MM-DD&to=YYYY-MM-DD ─────
// Data untuk Kalender Jatuh Tempo Pembayaran (berdasarkan batas_akhir_pembayaran).
async function calendar(req, res) {
  try {
    const { from, to } = req.query;
    if (!from || !to) return res.status(400).json({ error: 'Parameter from & to (YYYY-MM-DD) wajib' });
    let query = supabase.from('submissions')
      .select('id, nomor_pengajuan, kendaraan, vendor, cabang_manual, status, total_harga, jumlah_bayar, jumlah_dp, tanggal_bayar, batas_akhir_pembayaran')
      .in('status', ['Disetujui', 'Selesai'])
      .not('batas_akhir_pembayaran', 'is', null)
      .gte('batas_akhir_pembayaran', from)
      .lte('batas_akhir_pembayaran', to)
      .order('batas_akhir_pembayaran', { ascending: true });
    // Operasional biasa hanya lihat miliknya; Kepala Op & manajemen lihat semua.
    if (req.user.role === 'Operasional' && !isKepalaOp(req.user))
      query = isHRGA(req.user)
        ? query.or(`pemohon_id.eq.${req.user.id},jenis_pembelian.eq."${DANA_SOSIAL}"`)
        : query.eq('pemohon_id', req.user.id);
    const { data, error } = await query;
    if (error) throw error;
    res.json({ data: data || [] });
  } catch (err) {
    console.error('[calendar]', err);
    res.status(500).json({ error: 'Gagal mengambil kalender pembayaran' });
  }
}

// ── GET /api/submissions ──────────────────────────────────────────
async function list(req, res) {
  try {
   const { status, type, q, belum_bayar, belum_nota, cabang, page = 1, limit = 20 } = req.query;
    const offset = (page - 1) * limit;
    let query = supabase
      .from('submissions')
      .select(`
        id, nomor_pengajuan, type, status, tanggal, kendaraan, vendor, vendor2,
        vendor_pilihan, jenis_pembelian, total_harga, batas_akhir_pembayaran, revisi_count,
        revisi_diminta_at, revisi_selesai_at,
        nota_url, approval_at, tanggal_bayar, ditunda_sampai,
        pemohon:users!submissions_pemohon_id_fkey(name, cabang),
        verifikator:users!submissions_verifikator_id_fkey(name),
        approver:users!submissions_approver_id_fkey(name)
      `, { count: 'exact' })
      .order('tanggal', { ascending: false })
      .range(offset, offset + Number(limit) - 1);
    // Operasional biasa lihat punyanya sendiri, Kepala Op lihat semua
    if (req.user.role === 'Operasional' && !isKepalaOp(req.user))
      query = isHRGA(req.user)
        ? query.or(`pemohon_id.eq.${req.user.id},jenis_pembelian.eq."${DANA_SOSIAL}"`)
        : query.eq('pemohon_id', req.user.id);
    if (status) query = query.eq('status', status);
    if (belum_bayar) query = query.eq('status', 'Disetujui').or('jumlah_bayar.is.null,jumlah_bayar.eq.0');
    if (belum_nota) query = query.eq('status', 'Disetujui').gt('jumlah_bayar', 0).or('nota_url.is.null,nota_url.eq.');
    if (type)   query = query.eq('type', type);
    // Filter cabang = cabang project (cabang_manual), yang tampil di nomor pengajuan.
    if (cabang) query = query.eq('cabang_manual', cabang);
    // Pencarian server-side: nomor pengajuan + cabang (bersihkan karakter khusus PostgREST)
    if (q && q.trim()) {
      const term = q.replace(/[,()%*]/g, '').trim();
      if (term) query = query.or(`nomor_pengajuan.ilike.%${term}%,cabang.ilike.%${term}%`);
    }
    const { data, error, count } = await query;
    if (error) throw error;
    res.json({ data, total: count, page: Number(page), limit: Number(limit) });
  } catch (err) {
    console.error('[submissions/list]', err?.message || err);
    res.status(500).json({ error: 'Gagal mengambil data pengajuan' });
  }
}

// ── GET /api/submissions/:id ───────────────────────────────────────
async function getOne(req, res) {
  try {
    const { data, error } = await supabase
      .from('submissions')
      .select(`
        *,
        pemohon:users!submissions_pemohon_id_fkey(id, name, jabatan, cabang, nik, email),
        verifikator:users!submissions_verifikator_id_fkey(id, name, jabatan),
        approver:users!submissions_approver_id_fkey(id, name, jabatan),
        items:submission_items(*),
        messages(id, message, is_system, created_at, user:users(id, name, avatar_initials, role)),
        photos:submission_photos(id, file_name, file_url, file_size, created_at, uploaded_by)
      `)
      .eq('id', req.params.id)
      .single();
    if (error || !data) return res.status(404).json({ error: 'Pengajuan tidak ditemukan' });
    // Operasional biasa hanya boleh buka punyanya sendiri (Kepala Op boleh semua)
    if (req.user.role === 'Operasional' && !isKepalaOp(req.user) && data.pemohon_id !== req.user.id && !bolehHRGA(req.user, data.jenis_pembelian))
      return res.status(403).json({ error: 'Akses ditolak' });

    // Info kunci Request Pembayaran utk pemohon: nota tertunggak > 3 hari sejak pelunasan
    if (req.user.id === data.pemohon_id) {
      const batas = new Date(Date.now() - 3 * 86400000).toISOString();
      const { data: tunggak } = await supabase.from('submissions')
        .select('id, nomor_pengajuan')
        .eq('pemohon_id', req.user.id)
        .neq('jenis_pembelian', 'Beban Izin Kendaraan')
        .not('bayar_diminta_at', 'is', null)
        .not('tanggal_bayar', 'is', null)
        .or('nota_url.is.null,nota_url.eq.')
        .lt('tanggal_bayar', batas)
        .neq('id', data.id)
        .limit(1);
      if (tunggak?.length) data.nota_tertunggak = { id: tunggak[0].id, nomor: tunggak[0].nomor_pengajuan };
    }

    // Alur persetujuan efektif cabang + kapabilitas user ini (untuk gating tombol di UI)
    try {
      const flow       = await workflow.resolveFlow(data.cabang_manual, data.type);
      const perluVerif = !!flow.verifikasi;
      const perluApp   = !!flow.approval;
      const bisaVerif  = workflow.canVerify(req.user, flow, data.jenis_pembelian);
      const bisaSetuju = workflow.canApprove(req.user, flow, data.jenis_pembelian);
      data.workflow = {
        perlu_verifikasi:  perluVerif,
        perlu_approval:    perluApp,
        verifikasi_aktor:  flow.verifikasi,
        approval_aktor:    flow.approval,
        user_verifikasi:   bisaVerif,
        user_setujui:      bisaSetuju,
        user_verifikasi_snapshot: workflow.canVerifySnapshot(req.user, flow, data.jenis_pembelian),
        user_setujui_snapshot:    workflow.canApproveSnapshot(req.user, flow, data.jenis_pembelian),
        // bisa_verifikasi: tombol Verifikasi (jika tanpa approval, tombol ini sekaligus memfinalkan)
        bisa_verifikasi:   bisaVerif  && data.status === 'Menunggu Verifikasi',
        // bisa_setujui: tombol Setujui (hanya bila ada langkah persetujuan)
        bisa_setujui:      bisaSetuju && (perluVerif ? data.status === 'Terverifikasi' : data.status === 'Menunggu Verifikasi'),
      };
    } catch { /* non-fatal: UI fallback ke default */ }

    res.json({ data });
  } catch (err) {
    res.status(500).json({ error: 'Gagal mengambil data pengajuan' });
  }
}

// ── POST /api/submissions ──────────────────────────────────────────
async function create(req, res) {
  try {
    const {
      nomor_pengajuan, nomor_urut, cabang_manual,
      type, kendaraan, vendor, npwp, rekening_tujuan,
      vendor2, npwp2, rekening_tujuan2, jenis_pembelian, alasan, alasan_type, riwayat, riwayat2,
      batas_waktu_dana, batas_akhir_pembayaran, items, km_pengajuan,
      is_umum, ppn, pph23,
    } = req.body;

    // Pengajuan umum (barang kantor/GA) tidak punya kendaraan.
    if (!nomor_pengajuan || !type || !vendor || !items?.length)
      return res.status(400).json({ error: 'Semua field wajib diisi' });
    if (!is_umum && !kendaraan)
      return res.status(400).json({ error: 'Kendaraan wajib diisi' });
    // Aturan "PPh23 wajib" kini dibaca dari Master Jenis Pembelian (data-driven),
    // dengan fallback ke daftar lama bila tabel master belum ada.
    if (await isPph23Wajib(jenis_pembelian) && !(pph23 || '').trim())
      return res.status(400).json({ error: `Pph23 wajib diisi untuk jenis pembelian ${jenis_pembelian}` });

    // Cek duplikat nomor dalam project/cabang yang sama
    if (nomor_urut && cabang_manual) {
      const { count } = await supabase
        .from('submissions')
        .select('*', { count: 'exact', head: true })
        .eq('nomor_urut', nomor_urut)
        .eq('type', type)
        .ilike('cabang_manual', cabang_manual.trim())
      .neq('status', 'Dibatalkan');
      if (count > 0) {
        return res.status(400).json({
          error: `Nomor urut ${nomor_urut} sudah digunakan untuk ${type} di project/cabang ${cabang_manual}.`
        });
      }
    }

    // Total baris = i.total dari frontend (sudah net diskon); fallback hitung sendiri:
    // (qty × harga) − diskon. Tidak pernah negatif.
    const calcRow = i => {
      const gross = (parseFloat(i.satuan) || 1) * (Number(i.harga) || 0);
      const net   = gross - (Number(i.diskon) || 0);
      return Number(i.total) || Math.max(0, net);
    };
    const total1 = items.filter(i => i.vendor_num !== 2).reduce((s, i) => s + calcRow(i), 0);
    const ppnVal = Number(ppn) || 0;
    const submissionId = uuidv4();
    const now = new Date().toISOString();

    const { error: subErr } = await supabase.from('submissions').insert({
      id: submissionId,
      nomor_pengajuan, nomor_urut: nomor_urut || '', cabang_manual: cabang_manual || '',
      type, status: 'Menunggu Verifikasi',
      pemohon_id: req.user.id,
      cabang: req.user.cabang,
      kendaraan: is_umum ? '' : kendaraan,
      is_umum: !!is_umum,
      vendor, npwp: npwp || '',
      rekening_tujuan: rekening_tujuan || '',
      vendor2: vendor2 || '', npwp2: npwp2 || '', rekening_tujuan2: rekening_tujuan2 || '',
      vendor2_selected: !!(vendor2?.trim()),
      jenis_pembelian, alasan, alasan_type: alasan_type || '', riwayat, riwayat2: riwayat2 || '',
      km_pengajuan: km_pengajuan != null ? Number(km_pengajuan) : null,
      batas_waktu_dana, batas_akhir_pembayaran,
      total_harga: total1 + ppnVal,
      ppn: ppnVal,
      pph23: pph23 || '',
      tanggal: now,
    });
    if (subErr) throw subErr;

    // Insert items — total qty × harga, KM per item, kategori biaya (v10)
    await supabase.from('submission_items').insert(
      items.map((i, idx) => ({
        id: uuidv4(), submission_id: submissionId,
        penjelasan: i.penjelasan, satuan: i.satuan,
        harga: Number(i.harga) || 0,
        diskon: Number(i.diskon) || 0,
        total: calcRow(i),
        vendor_num: i.vendor_num || 1, urutan: idx + 1,
        km_pengajuan: i.km_pengajuan != null ? Number(i.km_pengajuan) : null,
        km_manual:    i.km_manual != null ? Number(i.km_manual) : null,
        tgl_manual:   i.tgl_manual || null,
        riwayat_dari: i.riwayat_dari || '',
        kategori_biaya: i.kategori_biaya || 'Lainnya',
      }))
    );

    // v10: auto-register plat ke master kendaraan (non-blocking).
    // v15: pengajuan umum (barang kantor) tidak didaftarkan ke master.
    if (!is_umum) autoRegisterVehicle(kendaraan, req.user.cabang).catch(() => {});

    await supabase.from('notification_schedule').upsert({
      id: uuidv4(), submission_id: submissionId,
      type: 'overdue_2days',
      scheduled_at: new Date(Date.now() + 2 * 86400000).toISOString(),
      sent: false,
    }, { onConflict: 'submission_id,type' });

    // ── Notifikasi & email — mengikuti profil alur cabang ────────
    // Dana Sosial tetap dialihkan ke HRGA (penangan de-facto); selain itu
    // aktor pertama ditentukan profil alur cabang (default PR→Verifikator,
    // PAR→Kepala Operasional).
    const tmplNew = emailTemplates.new_submission(nomor_pengajuan, req.user.name);
    if (jenis_pembelian === DANA_SOSIAL) {
      await notifyHRGA(submissionId, 'new_submission',
        `📋 Pengajuan Dana Sosial baru ${nomor_pengajuan} dari ${req.user.name} menunggu proses Anda.`);
      sendEmailToHRGA({ ...tmplNew, nomor: nomor_pengajuan, submissionId, type: 'new_submission' }).catch(() => {});
    } else {
      const flow  = await workflow.resolveFlow(cabang_manual, type);  // alur per project yg diajukan
      const actor = workflow.firstActor(flow);
      const aksi  = actor === flow.verifikasi ? 'verifikasi' : 'persetujuan';
      await notifyActor(actor, submissionId, 'new_submission',
        `📋 Pengajuan baru ${nomor_pengajuan} dari ${req.user.name} menunggu ${aksi} Anda.`);
      Promise.resolve(sendEmailToActor(actor, { ...tmplNew, nomor: nomor_pengajuan, submissionId, type: 'new_submission' })).catch(() => {});
    }

    res.status(201).json({ message: 'Pengajuan berhasil dibuat', nomor_pengajuan, id: submissionId });
  } catch (err) {
    console.error('[submissions/create]', err);
    res.status(500).json({ error: 'Gagal membuat pengajuan: ' + err.message });
  }
}

// ── PUT /api/submissions/:id/select-vendor ─────────────────────────
async function selectVendor(req, res) {
  try {
    const { vendor_pilihan, vendor_pilihan_alasan } = req.body;
    if (![1, 2].includes(Number(vendor_pilihan)))
      return res.status(400).json({ error: 'Pilihan vendor harus 1 atau 2' });

    const { data: sub } = await supabase.from('submissions')
      .select('status, nomor_pengajuan, pemohon_id, vendor, vendor2, ppn, items:submission_items(*)')
      .eq('id', req.params.id).single();
    if (!sub) return res.status(404).json({ error: 'Pengajuan tidak ditemukan' });

    const vNum = Number(vendor_pilihan);
    const selectedItems = sub.items.filter(i => i.vendor_num === vNum);
    const newTotal = selectedItems.reduce((s, i) => s + (Number(i.total) || 0), 0);

    await supabase.from('submissions').update({
      vendor_pilihan: vNum,
      vendor_pilihan_alasan: vendor_pilihan_alasan || '',
      total_harga: newTotal + (Number(sub.ppn) || 0),
    }).eq('id', req.params.id);

    await supabase.from('messages').insert({
      id: uuidv4(), submission_id: req.params.id, user_id: req.user.id,
      message: `🏆 ${req.user.name} memilih Vendor ${vNum} (${vNum===1?sub.vendor:sub.vendor2}). Alasan: ${vendor_pilihan_alasan||'-'}`,
      is_system: true,
    });

    res.json({ message: `Vendor ${vendor_pilihan} berhasil dipilih` });
  } catch (err) {
    res.status(500).json({ error: 'Gagal memilih vendor' });
  }
}

// Finalisasi ke status 'Disetujui'. Dipakai approve() dan verify() (saat alur
// tanpa langkah persetujuan → verifikasi langsung memfinalkan).
// setApprover=false membiarkan approver_id kosong (nama approver kosong).
async function finalizeApproval(req, sub, { setApprover, setVerifikator, actorLabel, viaVerifikasi }) {
  const id  = sub.id;
  const now = new Date().toISOString();
  const updateData = { status: 'Disetujui', approval_at: now };
  if (setApprover)    updateData.approver_id = req.user.id;
  if (setVerifikator) { updateData.verifikator_id = req.user.id; updateData.verifikasi_at = now; }
  await supabase.from('submissions').update(updateData).eq('id', id);

  // Bila finalisasi lewat verifikasi (alur tanpa approval), pelaku dicatat sebagai
  // verifikator yang memfinalkan — BUKAN sebagai penyetuju (approver tetap kosong).
  const msg = viaVerifikasi
    ? `✅ Diverifikasi & final oleh ${req.user.name}${actorLabel ? ` (${actorLabel})` : ''} — tanpa persetujuan terpisah. Silakan proses pembayaran.`
    : `✅ DISETUJUI oleh ${req.user.name}${actorLabel ? ` (${actorLabel})` : ''}. Silakan proses pembayaran.`;
  await supabase.from('messages').insert({
    id: uuidv4(), submission_id: id, user_id: req.user.id, message: msg, is_system: true,
  });

  await notifyUser(sub.pemohon_id, id, 'approved',
    `🎉 Pengajuan ${sub.nomor_pengajuan} Anda telah DISETUJUI.`);

  // Beri tahu Administration (Approval) utk proses nota & bayar — kecuali bila
  // yang menyetujui memang role Approval sendiri (hindari notif ke diri sendiri).
  const tmplApp = emailTemplates.approved(sub.nomor_pengajuan);
  if (req.user.role !== 'Approval') {
    await notifyRole('Approval', id, 'approved',
      `💰 ${sub.nomor_pengajuan} telah disetujui. Silakan proses pembayaran.`);
    sendEmailToRole('Approval', { ...tmplApp, nomor: sub.nomor_pengajuan, submissionId: id }).catch(() => {});
  }
  sendEmailToUser(sub.pemohon_id, { ...tmplApp, nomor: sub.nomor_pengajuan, submissionId: id, type: 'approved' }).catch(() => {});

  if (sub.batas_akhir_pembayaran) {
    const notifDate = new Date(new Date(sub.batas_akhir_pembayaran).getTime() - 2 * 86400000);
    if (notifDate > new Date()) {
      await supabase.from('notification_schedule').upsert({
        id: uuidv4(), submission_id: id, type: 'deadline_approaching',
        scheduled_at: notifDate.toISOString(), sent: false,
      }, { onConflict: 'submission_id,type' });
    }
  }
  await supabase.from('notification_schedule').update({ sent: true, sent_at: now })
    .eq('submission_id', id).eq('type', 'overdue_2days');

  logAudit(req, { action: 'setujui', target: sub.nomor_pengajuan, submissionId: id });
}

// ── PUT /api/submissions/:id/verify ───────────────────────────────
// Langkah verifikasi. Bila alur cabang tak punya langkah persetujuan,
// verifikasi sekaligus MEMFINALKAN (status Disetujui, approver kosong).
async function verify(req, res) {
  try {
    const { data: sub } = await supabase.from('submissions')
      .select('type, status, nomor_pengajuan, pemohon_id, jenis_pembelian, cabang_manual, batas_akhir_pembayaran')
      .eq('id', req.params.id).single();
    if (!sub) return res.status(404).json({ error: 'Pengajuan tidak ditemukan' });
    sub.id = req.params.id;

    const flow = await workflow.resolveFlow(sub.cabang_manual, sub.type);

    // Alur cabang ini tidak memakai langkah verifikasi terpisah.
    if (!flow.verifikasi)
      return res.status(400).json({ error: `Alur cabang ini tidak memakai verifikasi terpisah — langsung disetujui oleh ${flow.approval}` });

    if (!workflow.canVerify(req.user, flow, sub.jenis_pembelian))
      return res.status(403).json({ error: `Hanya ${flow.verifikasi} yang dapat memverifikasi pengajuan ini` });

    if (sub.status !== 'Menunggu Verifikasi')
      return res.status(400).json({ error: 'Status tidak memungkinkan verifikasi' });

    // Tidak ada langkah persetujuan → verifikasi memfinalkan (approver kosong).
    if (!flow.approval) {
      await finalizeApproval(req, sub, { setApprover: false, setVerifikator: true, actorLabel: flow.verifikasi, viaVerifikasi: true });
      return res.json({ message: 'Pengajuan berhasil diverifikasi & disetujui' });
    }

    const now = new Date().toISOString();
    await supabase.from('submissions').update({
      status: 'Terverifikasi', verifikator_id: req.user.id, verifikasi_at: now,
    }).eq('id', req.params.id);

    await supabase.from('messages').insert({
      id: uuidv4(), submission_id: req.params.id, user_id: req.user.id,
      message: `✅ Diverifikasi oleh ${req.user.name} (${req.user.jabatan})`, is_system: true,
    });

    await supabase.from('notification_schedule').upsert({
      id: uuidv4(), submission_id: req.params.id, type: 'overdue_2days',
      scheduled_at: new Date(Date.now() + 2 * 86400000).toISOString(), sent: false,
    }, { onConflict: 'submission_id,type' });

    await notifyActor(flow.approval, req.params.id, 'need_approval',
      `📋 Pengajuan ${sub.nomor_pengajuan} menunggu persetujuan Anda.`);
    await notifyUser(sub.pemohon_id, req.params.id, 'need_approval',
      `Pengajuan ${sub.nomor_pengajuan} sudah diverifikasi, menunggu persetujuan ${flow.approval}.`);

    const tmpl = emailTemplates.need_approval(sub.nomor_pengajuan);
    Promise.resolve(sendEmailToActor(flow.approval, { ...tmpl, nomor: sub.nomor_pengajuan, submissionId: req.params.id, type: 'need_approval' })).catch(() => {});
    sendEmailToUser(sub.pemohon_id, { ...tmpl, nomor: sub.nomor_pengajuan, submissionId: req.params.id }).catch(() => {});

    logAudit(req, { action: 'verifikasi', target: sub.nomor_pengajuan, submissionId: req.params.id });
    res.json({ message: 'Pengajuan berhasil diverifikasi' });
  } catch (err) {
    res.status(500).json({ error: 'Gagal memverifikasi pengajuan' });
  }
}

// ── PUT /api/submissions/:id/approve ──────────────────────────────
// Langkah persetujuan (final). Dari status Terverifikasi bila alur punya
// langkah verifikasi; dari Menunggu Verifikasi bila tidak.
async function approve(req, res) {
  try {
    const { data: sub } = await supabase.from('submissions')
      .select('type, status, nomor_pengajuan, pemohon_id, batas_akhir_pembayaran, jenis_pembelian, cabang_manual')
      .eq('id', req.params.id).single();
    if (!sub) return res.status(404).json({ error: 'Pengajuan tidak ditemukan' });
    sub.id = req.params.id;

    const flow       = await workflow.resolveFlow(sub.cabang_manual, sub.type);
    const needsVerif = !!flow.verifikasi;

    // Alur cabang ini tidak memakai langkah persetujuan (finalisasi via verifikasi).
    if (!flow.approval)
      return res.status(400).json({ error: 'Alur cabang ini tidak memakai langkah persetujuan — finalisasi dilakukan saat verifikasi' });

    if (!workflow.canApprove(req.user, flow, sub.jenis_pembelian))
      return res.status(403).json({ error: `Hanya ${flow.approval} yang dapat menyetujui pengajuan ini` });

    if (needsVerif) {
      if (sub.status !== 'Terverifikasi')
        return res.status(400).json({ error: 'Pengajuan belum diverifikasi' });
    } else {
      if (sub.status !== 'Menunggu Verifikasi')
        return res.status(400).json({ error: 'Pengajuan sudah diproses sebelumnya' });
    }

    await finalizeApproval(req, sub, {
      setApprover: true,
      setVerifikator: !needsVerif,     // tanpa verifikasi → approver merangkap verifikator
      actorLabel: !needsVerif ? flow.approval : null,
    });
    res.json({ message: 'Pengajuan berhasil disetujui' });
  } catch (err) {
    console.error('[submissions/approve]', err);
    res.status(500).json({ error: 'Gagal menyetujui pengajuan' });
  }
}

// ── PUT /api/submissions/:id/reject ───────────────────────────────
async function reject(req, res) {
  try {
    const { alasan_tolak } = req.body;
    if (!alasan_tolak?.trim()) return res.status(400).json({ error: 'Alasan penolakan wajib diisi' });

    const { data: sub } = await supabase.from('submissions')
      .select('type, status, nomor_pengajuan, pemohon_id, jenis_pembelian, cabang_manual').eq('id', req.params.id).single();
    if (!sub) return res.status(404).json({ error: 'Pengajuan tidak ditemukan' });

    // Authorization — siapa pun dalam rantai alur project boleh menolak
    const flow = await workflow.resolveFlow(sub.cabang_manual, sub.type);
    if (!workflow.canVerify(req.user, flow, sub.jenis_pembelian) &&
        !workflow.canApprove(req.user, flow, sub.jenis_pembelian))
      return res.status(403).json({ error: 'Anda tidak memiliki izin menolak pengajuan ini' });

    const now = new Date().toISOString();
    await supabase.from('submissions').update({
      status: 'Ditolak', approver_id: req.user.id, approval_at: now, alasan_tolak,
    }).eq('id', req.params.id);

    await supabase.from('messages').insert({
      id: uuidv4(), submission_id: req.params.id, user_id: req.user.id,
      message: `❌ DITOLAK oleh ${req.user.name}: ${alasan_tolak}`, is_system: true,
    });

    await notifyUser(sub.pemohon_id, req.params.id, 'rejected',
      `❌ Pengajuan ${sub.nomor_pengajuan} ditolak. Alasan: ${alasan_tolak}`);

    const tmplRej = emailTemplates.rejected(sub.nomor_pengajuan, alasan_tolak);
    sendEmailToUser(sub.pemohon_id, { ...tmplRej, nomor: sub.nomor_pengajuan, submissionId: req.params.id, type: 'rejected' }).catch(() => {});

    await supabase.from('notification_schedule').update({ sent: true, sent_at: now })
      .eq('submission_id', req.params.id).eq('type', 'overdue_2days');

    logAudit(req, { action: 'tolak', target: sub.nomor_pengajuan, submissionId: req.params.id, detail: alasan_tolak });
    res.json({ message: 'Pengajuan berhasil ditolak' });
  } catch (err) {
    res.status(500).json({ error: 'Gagal menolak pengajuan' });
  }
}

// ── GET /api/submissions/overdue-action ───────────────────────────
// Pengajuan > 3 hari yang butuh tindakan dari user saat ini
async function overdueForAction(req, res) {
  try {
    const user = req.user;
    const threeDaysAgo = new Date(Date.now() - 3 * 86400000).toISOString();

    let statuses = [];
    let typeFilter = null;

    if (user.role === 'Verifikator') {
      statuses = ['Menunggu Verifikasi'];
      typeFilter = 'PR';                        // Verifikator hanya tangani PR
    } else if (user.role === 'Approval') {
      statuses = ['Terverifikasi', 'Disetujui']; // approve PR + proses bayar PR/PAR
    } else if (isKepalaOp(user)) {
      statuses = ['Menunggu Verifikasi'];
      typeFilter = 'PAR';                        // Kepala Op tangani PAR
    } else if (user.role === 'Admin') {
      statuses = ['Menunggu Verifikasi', 'Terverifikasi', 'Disetujui'];
    } else {
      return res.json({ data: [] });             // Operasional biasa: tidak ada
    }

    let query = supabase
      .from('submissions')
      .select(`
        id, nomor_pengajuan, type, status, tanggal, kendaraan,
        total_harga, jumlah_bayar, jumlah_dp, nota_url, approval_at, revisi_selesai_at,
        pemohon:users!submissions_pemohon_id_fkey(name)
      `)
      .in('status', statuses)
      .lt('tanggal', threeDaysAgo)
      .order('tanggal', { ascending: true });

    if (typeFilter) query = query.eq('type', typeFilter);

    const { data, error } = await query;
    if (error) throw error;

    const result = (data || [])
      // Dibayar lunas tapi nota belum ada → yang ditunggu adalah PEMOHON (upload nota),
      // bukan tindakan Approval/Admin — jangan tampil di modal ini
      .filter(s => !(s.status === 'Disetujui' && Number(s.jumlah_bayar) > 0 && !s.nota_url))
      .map(s => {
        const paid = Number(s.jumlah_bayar) > 0;
        // Umur dihitung dari TAHAP AKTIF: Disetujui sejak approval_at, hasil revisi sejak
        // revisi_selesai_at, selain itu sejak dibuat — lihat helper waitingSince().
        const baseDate = waitingSince(s);
        return {
          ...s,
          days: Math.floor((Date.now() - new Date(baseDate).getTime()) / 86400000),
          action: s.status === 'Menunggu Verifikasi'
            ? (s.type === 'PAR' ? 'Perlu persetujuan Anda' : 'Perlu verifikasi')
            : s.status === 'Terverifikasi' ? 'Perlu persetujuan Anda'
            : paid ? 'Siap ditutup ke Arsip'
            : (Number(s.jumlah_dp) > 0 ? 'Perlu pelunasan' : 'Perlu proses pembayaran'),
        };
      })
      // Konsisten dengan judul modal: hanya yang benar-benar >3 hari di tahapnya
      .filter(s => s.days >= 3);

    res.json({ data: result });
  } catch (err) {
    console.error('[overdueForAction]', err);
    res.status(500).json({ error: 'Gagal mengambil pengajuan overdue' });
  }
}


// ── PUT /api/submissions/:id/cancel — Batalkan (soft delete, Admin) ──────────
// Dokumen tetap ada (status "Dibatalkan"), keluar dari semua antrean aktif.
async function cancelSubmission(req, res) {
  try {
    const { alasan } = req.body;
    if (!alasan?.trim()) return res.status(400).json({ error: 'Alasan pembatalan wajib diisi' });

    const { data: sub } = await supabase.from('submissions')
      .select('id, nomor_pengajuan, status, pemohon_id, jumlah_bayar, jumlah_dp')
      .eq('id', req.params.id).single();
    if (!sub) return res.status(404).json({ error: 'Pengajuan tidak ditemukan' });

    if (['Selesai', 'Dibatalkan'].includes(sub.status))
      return res.status(400).json({ error: `Pengajuan berstatus ${sub.status} tidak dapat dibatalkan` });
    if (Number(sub.jumlah_bayar) > 0 || Number(sub.jumlah_dp) > 0)
      return res.status(400).json({ error: 'Pengajuan yang sudah ada pembayaran/DP tidak dapat dibatalkan dari UI' });

    // Bebaskan nomor: beri sufiks -BATAL agar nomor asli bisa dipakai ulang
    const { count: nBatal } = await supabase.from('submissions')
      .select('*', { count: 'exact', head: true })
      .ilike('nomor_pengajuan', `${sub.nomor_pengajuan}-BATAL%`);
    const nomorBatal = `${sub.nomor_pengajuan}-BATAL${nBatal > 0 ? nBatal + 1 : ''}`;
    
    const { error } = await supabase.from('submissions').update({
      status:          'Dibatalkan',
      alasan_batal:    alasan.trim(),
      dibatalkan_at:   new Date().toISOString(),
      dibatalkan_oleh: req.user.id,
      nomor_pengajuan: nomorBatal,
    }).eq('id', sub.id);
    if (error) throw error;

    await notifyUser(sub.pemohon_id, sub.id, 'dibatalkan',
      `Pengajuan ${sub.nomor_pengajuan} dibatalkan oleh ${req.user.name}: ${alasan.trim()}`);
    logAudit(req, { action: 'batalkan', target: sub.nomor_pengajuan, submissionId: sub.id, detail: `${alasan.trim()} · nomor dibebaskan: ${sub.nomor_pengajuan} → ${nomorBatal}` });

    res.json({ message: `Pengajuan ${sub.nomor_pengajuan} dibatalkan` });
  } catch (err) {
    res.status(500).json({ error: 'Gagal membatalkan: ' + err.message });
  }
}

// ── DELETE /api/submissions/:id — Hapus permanen (Admin) ─────────────────────
// HANYA untuk pengajuan yang belum tersentuh proses (salah input / dobel).
// Wajib konfirmasi dengan mengetik ulang nomor pengajuan.
async function hardDeleteSubmission(req, res) {
  try {
    const { alasan, konfirmasi_nomor } = req.body;
    if (!alasan?.trim()) return res.status(400).json({ error: 'Alasan penghapusan wajib diisi' });

    const { data: sub } = await supabase.from('submissions')
      .select('id, nomor_pengajuan, status, jumlah_bayar, jumlah_dp, nota_url')
      .eq('id', req.params.id).single();
    if (!sub) return res.status(404).json({ error: 'Pengajuan tidak ditemukan' });

    if (sub.status !== 'Menunggu Verifikasi')
      return res.status(400).json({ error: 'Hanya pengajuan berstatus "Menunggu Verifikasi" (belum diproses) yang dapat dihapus permanen. Gunakan Batalkan untuk yang sudah berjalan.' });
    if (Number(sub.jumlah_bayar) > 0 || Number(sub.jumlah_dp) > 0 || sub.nota_url)
      return res.status(400).json({ error: 'Pengajuan dengan pembayaran/nota tidak dapat dihapus' });
    if (konfirmasi_nomor !== sub.nomor_pengajuan)
      return res.status(400).json({ error: 'Konfirmasi nomor pengajuan tidak cocok' });

    // Catat ke audit SEBELUM menghapus (log tidak ber-FK, tetap ada setelah delete)
    await logAudit(req, { action: 'hapus_permanen', target: sub.nomor_pengajuan, submissionId: sub.id, detail: alasan.trim() });

    // Urutan pembersihan turunan (FK melingkar: null-kan active_revision_id dulu)
    const sid = sub.id;
    await supabase.from('submissions').update({ active_revision_id: null }).eq('id', sid);
    const { data: snaps } = await supabase.from('revision_snapshots').select('id').eq('submission_id', sid);
    if (snaps?.length) {
      const snapIds = snaps.map(r => r.id);
      await supabase.from('revision_snapshot_items').delete().in('snapshot_id', snapIds);
      await supabase.from('revision_snapshots').delete().eq('submission_id', sid);
    }
    // Foto (tabel + file storage, best-effort)
    try {
      const { data: photos } = await supabase.from('submission_photos').select('id, url').eq('submission_id', sid);
      if (photos?.length) {
        await supabase.from('submission_photos').delete().eq('submission_id', sid);
      }
    } catch { /* abaikan */ }
    await supabase.from('messages').delete().eq('submission_id', sid);
    await supabase.from('notifications').delete().eq('submission_id', sid);
    await supabase.from('submission_items').delete().eq('submission_id', sid);
    const { error } = await supabase.from('submissions').delete().eq('id', sid);
    if (error) throw error;

    res.json({ message: `Pengajuan ${sub.nomor_pengajuan} dihapus permanen` });
  } catch (err) {
    res.status(500).json({ error: 'Gagal menghapus: ' + err.message });
  }
}


// ── Deteksi Pengajuan Ganda ──────────────────────────────────────────────────
// Memperingatkan, TIDAK memblokir. Cocok bila: kendaraan sama (atau cabang+jenis
// utk pengajuan umum) + ada item yang mirip + status masih hidup + dalam 30 hari.
const STATUS_HIDUP = ['Menunggu Verifikasi', 'Terverifikasi', 'Disetujui'];

// Normalisasi teks item: huruf kecil, buang tanda baca & spasi ganda
function normTxt(t) {
  return String(t || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Mirip bila salah satu memuat yang lain, atau berbagi >= 2 kata bermakna (>3 huruf)
function itemMirip(a, b) {
  const na = normTxt(a), nb = normTxt(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (na.includes(nb) || nb.includes(na)) return true;
  const wa = new Set(na.split(' ').filter(w => w.length > 3));
  const wb = nb.split(' ').filter(w => w.length > 3);
  return wb.filter(w => wa.has(w)).length >= 2;
}

// POST /api/submissions/check-duplicate
// body: { kendaraan, cabang, jenis_pembelian, is_umum, items: [{penjelasan}], exclude_id? }
async function checkDuplicate(req, res) {
  try {
    const { kendaraan, cabang, jenis_pembelian, is_umum, items = [], exclude_id } = req.body;
    const penjelasanList = items.map(i => i?.penjelasan).filter(Boolean);
    if (!penjelasanList.length) return res.json({ data: [] });

    const sejak = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();

    let query = supabase
      .from('submissions')
      .select(`id, nomor_pengajuan, status, tanggal, kendaraan, cabang, total_harga,
               is_umum, jenis_pembelian,
               pemohon:users!submissions_pemohon_id_fkey(name),
               items:submission_items(penjelasan)`)
      .in('status', STATUS_HIDUP)
      .gte('tanggal', sejak)
      .order('tanggal', { ascending: false })
      .limit(50);

    if (is_umum) {
      if (!cabang?.trim()) return res.json({ data: [] });
      query = query.eq('is_umum', true).eq('cabang', cabang.trim());
      if (jenis_pembelian) query = query.eq('jenis_pembelian', jenis_pembelian);
    } else {
      if (!kendaraan?.trim()) return res.json({ data: [] });
      query = query.eq('kendaraan', kendaraan.trim());
    }
    if (exclude_id) query = query.neq('id', exclude_id);

    const { data, error } = await query;
    if (error) throw error;

    // Saring: hanya yang punya item mirip
    const hasil = [];
    for (const sub of data || []) {
      const cocok = [];
      for (const it of (sub.items || [])) {
        if (penjelasanList.some(p => itemMirip(p, it.penjelasan))) cocok.push(it.penjelasan);
      }
      if (cocok.length) {
        hasil.push({
          id: sub.id, nomor_pengajuan: sub.nomor_pengajuan, status: sub.status,
          tanggal: sub.tanggal, kendaraan: sub.kendaraan, cabang: sub.cabang,
          total_harga: sub.total_harga, pemohon: sub.pemohon?.name || null,
          item_mirip: [...new Set(cocok)].slice(0, 3),
        });
      }
    }

    res.json({ data: hasil.slice(0, 5) });
  } catch (err) {
    // Fitur bantu — jangan pernah menggagalkan alur pengajuan
    console.error('[check-duplicate]', err.message);
    res.json({ data: [] });
  }
}

// ── PUT /api/submissions/:id/request-payment ───────────────────────
// Pemohon meminta pembayaran: sekali saja (idempoten, anti double-click di server)
async function requestPayment(req, res) {
  try {
    const { data: sub } = await supabase.from('submissions')
      .select('id, status, pemohon_id, nomor_pengajuan, bayar_diminta_at, tanggal_bayar, jumlah_bayar, total_harga')
      .eq('id', req.params.id).single();
    if (!sub) return res.status(404).json({ error: 'Pengajuan tidak ditemukan' });
    if (req.user.id !== sub.pemohon_id)
      return res.status(403).json({ error: 'Hanya pemohon pengajuan ini yang dapat meminta pembayaran' });
    if (sub.status !== 'Disetujui')
      return res.status(400).json({ error: 'Request pembayaran hanya untuk pengajuan berstatus Disetujui' });
    // v33: deteksi kekurangan bayar (mis. akibat revisi harga NAIK setelah dibayar)
    const sudahBayar = Number(sub.jumlah_bayar) || 0;
    const totalKini  = Number(sub.total_harga) || 0;
    const adaKekurangan = !!sub.tanggal_bayar && sudahBayar > 0 && sudahBayar < totalKini;

    if (sub.tanggal_bayar && !adaKekurangan)
      return res.status(400).json({ error: 'Pengajuan ini sudah lunas dibayarkan' });
    if (sub.bayar_diminta_at)
      return res.status(400).json({ error: 'Pembayaran sudah pernah direquest' });

    // Kunci: ada pengajuan lain milik pemohon (direquest & sudah dibayar) yang notanya menunggak > 3 hari
    const batas = new Date(Date.now() - 3 * 86400000).toISOString();
    const { data: tunggak } = await supabase.from('submissions')
      .select('id, nomor_pengajuan')
      .eq('pemohon_id', req.user.id)
      .neq('jenis_pembelian', 'Beban Izin Kendaraan')
      .not('bayar_diminta_at', 'is', null)
      .not('tanggal_bayar', 'is', null)
      .or('nota_url.is.null,nota_url.eq.')
      .lt('tanggal_bayar', batas)
      .neq('id', sub.id)
      .limit(1);
    if (tunggak?.length)
      return res.status(403).json({ error: `Terkunci: unggah dulu nota pembayaran ${tunggak[0].nomor_pengajuan} yang menunggak lebih dari 3 hari` });

    // Idempoten: hanya set bila masih kosong (race-safe terhadap double click)
    const { data: updated } = await supabase.from('submissions')
      .update({ bayar_diminta_at: new Date().toISOString(), bayar_diminta_oleh: req.user.id })
      .eq('id', sub.id).is('bayar_diminta_at', null)
      .select('id');
    if (!updated?.length)
      return res.status(400).json({ error: 'Pembayaran sudah pernah direquest' });

    // Notifikasi in-app ke Approval (tanpa email, sesuai keputusan)
// Notifikasi in-app + push ke Approval & Verifikator (tanpa email)
    await notifyRole('Approval', sub.id, 'need_approval',
      `💳 ${req.user.name} meminta pembayaran ${sub.nomor_pengajuan}`);
    await notifyRole('Verifikator', sub.id, 'need_approval',
      `💳 ${req.user.name} meminta pembayaran ${sub.nomor_pengajuan}`);

    res.json({ message: 'Request pembayaran terkirim' });
  } catch (err) {
    console.error('[requestPayment]', err);
    res.status(500).json({ error: 'Gagal mengirim request pembayaran' });
  }
}

// ── PUT /api/submissions/:id/request-revisi ─────────────────────────
// Pemohon MENGAJUKAN usulan revisi + alasan (arah pemohon → approver).
// Muncul sbg kartu di dashboard Verifikator/Approval/Admin. Idempoten.
const STATUS_USUL_REVISI = ['Menunggu Verifikasi', 'Terverifikasi', 'Disetujui'];
async function requestRevisi(req, res) {
  try {
    const { alasan } = req.body;
    if (!alasan || !alasan.trim())
      return res.status(400).json({ error: 'Alasan revisi wajib diisi' });

    const { data: sub } = await supabase.from('submissions')
      .select('id, status, pemohon_id, nomor_pengajuan, usul_revisi_at')
      .eq('id', req.params.id).single();
    if (!sub) return res.status(404).json({ error: 'Pengajuan tidak ditemukan' });
    if (req.user.id !== sub.pemohon_id)
      return res.status(403).json({ error: 'Hanya pemohon pengajuan ini yang dapat mengajukan revisi' });
    if (!STATUS_USUL_REVISI.includes(sub.status))
      return res.status(400).json({ error: `Usulan revisi tidak bisa diajukan untuk status ${sub.status}` });
    if (sub.usul_revisi_at)
      return res.status(400).json({ error: 'Usulan revisi sudah pernah diajukan' });

    // Idempoten (race-safe terhadap double click): set hanya bila masih kosong.
    const { data: updated } = await supabase.from('submissions')
      .update({
        usul_revisi_at: new Date().toISOString(),
        usul_revisi_oleh: req.user.id,
        usul_revisi_alasan: alasan.trim(),
      })
      .eq('id', sub.id).is('usul_revisi_at', null)
      .select('id');
    if (!updated?.length)
      return res.status(400).json({ error: 'Usulan revisi sudah pernah diajukan' });

    await supabase.from('messages').insert({
      id: uuidv4(), submission_id: sub.id, user_id: req.user.id,
      message: `📝 ${req.user.name} mengajukan REVISI: ${alasan.trim()}`,
      is_system: true,
    });

    await notifyRole('Verifikator', sub.id, 'need_approval',
      `📝 ${req.user.name} mengajukan revisi ${sub.nomor_pengajuan}`);
    await notifyRole('Approval', sub.id, 'need_approval',
      `📝 ${req.user.name} mengajukan revisi ${sub.nomor_pengajuan}`);

    res.json({ message: 'Usulan revisi terkirim' });
  } catch (err) {
    console.error('[requestRevisi]', err);
    res.status(500).json({ error: 'Gagal mengirim usulan revisi' });
  }
}

// ── PUT /api/submissions/:id/request-pelunasan ──────────────────────
// Pemohon meminta PELUNASAN sisa setelah DP dibayar (idempoten).
async function requestPelunasan(req, res) {
  try {
    const { data: sub } = await supabase.from('submissions')
      .select('id, status, pemohon_id, nomor_pengajuan, total_harga, jumlah_dp, jumlah_bayar, pelunasan_diminta_at')
      .eq('id', req.params.id).single();
    if (!sub) return res.status(404).json({ error: 'Pengajuan tidak ditemukan' });
    if (req.user.id !== sub.pemohon_id)
      return res.status(403).json({ error: 'Hanya pemohon pengajuan ini yang dapat meminta pelunasan' });
    if (sub.status !== 'Disetujui')
      return res.status(400).json({ error: 'Request pelunasan hanya untuk pengajuan berstatus Disetujui' });
    if (!(Number(sub.jumlah_dp) > 0))
      return res.status(400).json({ error: 'Belum ada DP yang tercatat pada pengajuan ini' });

    const sisa = Math.max(0, (Number(sub.total_harga) || 0) - ((Number(sub.jumlah_dp) || 0) + (Number(sub.jumlah_bayar) || 0)));
    if (sisa <= 0)
      return res.status(400).json({ error: 'Pengajuan ini sudah lunas (tidak ada sisa)' });
    if (sub.pelunasan_diminta_at)
      return res.status(400).json({ error: 'Pelunasan sudah pernah direquest' });

    // Idempoten (race-safe): set hanya bila masih kosong.
    const { data: updated } = await supabase.from('submissions')
      .update({ pelunasan_diminta_at: new Date().toISOString(), pelunasan_diminta_oleh: req.user.id })
      .eq('id', sub.id).is('pelunasan_diminta_at', null)
      .select('id');
    if (!updated?.length)
      return res.status(400).json({ error: 'Pelunasan sudah pernah direquest' });

    const fmt = new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', minimumFractionDigits: 0 }).format(sisa);
    await supabase.from('messages').insert({
      id: uuidv4(), submission_id: sub.id, user_id: req.user.id,
      message: `💵 ${req.user.name} meminta PELUNASAN sisa ${fmt} (setelah DP).`,
      is_system: true,
    });
    await notifyRole('Verifikator', sub.id, 'need_approval',
      `💵 ${req.user.name} meminta pelunasan ${sub.nomor_pengajuan} (sisa ${fmt})`);
    await notifyRole('Approval', sub.id, 'need_approval',
      `💵 ${req.user.name} meminta pelunasan ${sub.nomor_pengajuan} (sisa ${fmt})`);

    res.json({ message: 'Request pelunasan terkirim' });
  } catch (err) {
    console.error('[requestPelunasan]', err);
    res.status(500).json({ error: 'Gagal mengirim request pelunasan' });
  }
}

// ── PUT /api/submissions/:id/request-verification ───────────────────
// Pemohon meminta verifikasi setelah pengajuan menggantung ≥ 2 hari (sekali, idempoten)
async function requestVerification(req, res) {
  try {
    const { data: sub } = await supabase.from('submissions')
      .select('id, status, pemohon_id, nomor_pengajuan, verif_diminta_at, tanggal, jenis_pembelian')
      .eq('id', req.params.id).single();
    if (!sub) return res.status(404).json({ error: 'Pengajuan tidak ditemukan' });
    if (req.user.id !== sub.pemohon_id)
      return res.status(403).json({ error: 'Hanya pemohon pengajuan ini yang dapat meminta verifikasi' });
    if (sub.status !== 'Menunggu Verifikasi')
      return res.status(400).json({ error: 'Request verifikasi hanya untuk pengajuan berstatus Menunggu Verifikasi' });
    if (sub.verif_diminta_at)
      return res.status(400).json({ error: 'Verifikasi sudah pernah diminta' });
    // Umur pengajuan minimal 2 hari (dihitung server, tidak bisa diakali klien)
    if (Date.now() - new Date(sub.tanggal).getTime() < 2 * 86400000)
      return res.status(400).json({ error: 'Request verifikasi baru tersedia setelah pengajuan menunggu 2 hari' });

    // Idempoten: hanya set bila masih kosong (race-safe terhadap double click)
    const { data: updated } = await supabase.from('submissions')
      .update({ verif_diminta_at: new Date().toISOString(), verif_diminta_oleh: req.user.id })
      .eq('id', sub.id).is('verif_diminta_at', null)
      .select('id');
    if (!updated?.length)
      return res.status(400).json({ error: 'Verifikasi sudah pernah diminta' });

    // Notifikasi in-app + push ke Verifikator; Dana Sosial → HRGA juga (pemroses utamanya)
    await notifyRole('Verifikator', sub.id, 'new_submission',
      `⏰ ${req.user.name} meminta verifikasi ${sub.nomor_pengajuan} (menunggu ${Math.floor((Date.now() - new Date(sub.tanggal).getTime()) / 86400000)} hari)`);
    if (sub.jenis_pembelian === DANA_SOSIAL) {
      await notifyHRGA(sub.id, 'new_submission',
        `⏰ ${req.user.name} meminta verifikasi ${sub.nomor_pengajuan} (Dana Sosial)`);
    }
    logAudit(req, { action: 'request_verif', target: sub.nomor_pengajuan, submissionId: sub.id, detail: 'Pemohon meminta verifikasi' });

    res.json({ message: 'Request verifikasi terkirim' });
  } catch (err) {
    console.error('[requestVerification]', err);
    res.status(500).json({ error: 'Gagal mengirim request verifikasi' });
  }
}

// ── PUT /api/submissions/:id/tunda ─────────────────────────────────
// Verifikator/Approval menunda pengajuan yang menggantung > 3 hari (sekali saja, 1–4 hari)
async function tundaSubmission(req, res) {
  try {
    const { alasan, durasi } = req.body;
    const d = parseInt(durasi);
    if (!alasan || !alasan.trim())
      return res.status(400).json({ error: 'Alasan penundaan wajib diisi' });
    if (!(d >= 1 && d <= 4))
      return res.status(400).json({ error: 'Durasi penundaan harus 1–4 hari' });

    const { data: sub } = await supabase.from('submissions')
      .select('id, status, nomor_pengajuan, tanggal, ditunda_sampai, pemohon_id')
      .eq('id', req.params.id).single();
    if (!sub) return res.status(404).json({ error: 'Pengajuan tidak ditemukan' });

    if (!['Menunggu Verifikasi', 'Terverifikasi'].includes(sub.status))
      return res.status(400).json({ error: 'Hanya pengajuan yang masih menunggu proses yang dapat ditunda' });
    // Ambang: > 3 hari sejak tanggal pengajuan
    if (Date.now() - new Date(sub.tanggal).getTime() < 3 * 86400000)
      return res.status(400).json({ error: 'Penundaan hanya untuk pengajuan yang sudah lebih dari 3 hari' });
    // Sekali tunda saja
    if (sub.ditunda_sampai)
      return res.status(400).json({ error: 'Pengajuan ini sudah pernah ditunda' });

    const sampai = new Date(Date.now() + d * 86400000);
    const sampaiStr = sampai.toISOString().slice(0, 10); // date (YYYY-MM-DD)

    const { error: upErr } = await supabase.from('submissions')
      .update({
        ditunda_sampai: sampaiStr,
        alasan_tunda: alasan.trim(),
        ditunda_oleh: req.user.id,
        ditunda_at: new Date().toISOString(),
      })
      .eq('id', sub.id).is('ditunda_sampai', null); // idempoten: sekali tunda
    if (upErr) return res.status(500).json({ error: 'Gagal menyimpan penundaan' });

    const fmtSampai = sampai.toLocaleDateString('id-ID', { day: '2-digit', month: 'long', year: 'numeric' });
    // Notifikasi in-app + push ke pemohon (pengajuannya dijeda, beserta alasan)
    await notifyUser(sub.pemohon_id, sub.id, 'new_submission',
      `⏸️ Pengajuan ${sub.nomor_pengajuan} ditunda ${req.user.name} sampai ${fmtSampai}. Alasan: ${alasan.trim()}`);

    logAudit(req, { action: 'tunda', target: sub.nomor_pengajuan, submissionId: sub.id, detail: `Ditunda ${d} hari (s/d ${sampaiStr}) · alasan: ${alasan.trim()}` });
    res.json({ message: 'Pengajuan ditunda', ditunda_sampai: sampaiStr });
  } catch (err) {
    console.error('[tundaSubmission]', err);
    res.status(500).json({ error: 'Gagal menunda pengajuan' });
  }
}

module.exports = { list, getOne, create, verify, approve, reject, stats, selectVendor, overdueForAction, cancelSubmission, hardDeleteSubmission, checkDuplicate, requestPayment, requestVerification, requestRevisi, requestPelunasan, tundaSubmission, calendar };
