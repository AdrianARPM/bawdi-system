// src/pages/DetailPage.jsx  — v7 (Dark Mode Tahap 3: hanya penambahan varian dark:, tanpa perubahan fitur — basis v6 FIXED)
// - RevisiEditor diimport dari komponen terpisah (bukan inline)
// - Bug fix: item form tidak kehilangan fokus
import { useState, useEffect, useRef } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import {
  ChevronLeft, Send, Check, User, Download, Eye,
  X, ZoomIn, Upload, FileText, CreditCard, Lock,
  RefreshCw, Loader, Trash2, PauseCircle, Copy
} from 'lucide-react';
import toast from 'react-hot-toast';
import { submissionAPI, messageAPI, revisionAPI, photoAPI } from '../utils/api';
import { exportSinglePDF } from '../utils/exportHelper';
import { Card, Button, Spinner, fmtDate, fmtDateTime, fmtCurrency, daysSince, staleAnchor, RevisiBadge } from '../components/ui';
import RevisiEditor from '../components/RevisiEditor';  // ← import dari file terpisah
import useAuthStore from '../context/authStore';

/* ── STATUS CONFIG ───────────────────────────────────────────── */
const STATUS_COLOR = {
  'Menunggu Verifikasi': 'bg-amber-100 dark:bg-amber-500/10 text-amber-700 dark:text-amber-300',
  'Terverifikasi':       'bg-blue-100 dark:bg-blue-500/10 text-blue-700 dark:text-blue-300',
  'Disetujui':           'bg-emerald-100 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  'Ditolak':             'bg-red-100 dark:bg-red-500/10 text-red-700 dark:text-red-300',
  'Perlu Revisi':        'bg-purple-100 dark:bg-purple-500/10 text-purple-700 dark:text-purple-300',
  'Selesai':             'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400',
};
const SNAP_STATUS_COLOR = {
  draft:         'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400',
  submitted:     'bg-amber-100 dark:bg-amber-500/10 text-amber-700 dark:text-amber-300',
  terverifikasi: 'bg-blue-100 dark:bg-blue-500/10 text-blue-700 dark:text-blue-300',
  disetujui:     'bg-emerald-100 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  ditolak:       'bg-red-100 dark:bg-red-500/10 text-red-700 dark:text-red-300',
};
const SNAP_STATUS_LABEL = {
  draft:         'Draft',
  submitted:     'Menunggu Verifikasi',
  terverifikasi: 'Terverifikasi',
  disetujui:     'Disetujui',
  ditolak:       'Ditolak',
};

/* ── LIGHTBOX ────────────────────────────────────────────────── */
function Lightbox({ photo, onClose }) {
  if (!photo) return null;
  const isImg = photo.file_url?.match(/\.(jpg|jpeg|png|webp)/i);
  return (
    <div className="fixed inset-0 bg-black/90 z-50 flex items-center justify-center p-4" onClick={onClose}>
      <button onClick={onClose} className="absolute top-4 right-4 text-white p-2 rounded-full bg-white/10">
        <X size={20}/>
      </button>
      <div className="max-w-3xl max-h-full" onClick={e => e.stopPropagation()}>
        <p className="text-white text-sm font-semibold mb-3 text-center">{photo.file_name}</p>
        {isImg
          ? <img src={photo.file_url} alt={photo.file_name} className="max-w-full max-h-[90vh] object-contain rounded-2xl"/>
          : (
            <div className="bg-white dark:bg-slate-900 rounded-2xl p-8 text-center">
              <p className="mb-4">📄 {photo.file_name}</p>
              <a href={photo.file_url} target="_blank" rel="noreferrer"
                className="bg-amber-500 text-white px-4 py-2 rounded-xl text-sm font-bold">
                Buka PDF
              </a>
            </div>
          )
        }
        <div className="flex justify-center mt-4">
          <a href={photo.file_url} download={photo.file_name} target="_blank" rel="noreferrer"
            className="flex items-center gap-2 bg-white/20 text-white px-4 py-2 rounded-xl text-sm font-semibold">
            <Download size={15}/> Download
          </a>
        </div>
      </div>
    </div>
  );
}

/* ── PANEL SATU REVISI (tampilan snapshot) ───────────────────── */
function RevisiPanel({ snapshot, sub, user, onAction }) {
  const sc = SNAP_STATUS_COLOR[snapshot.status] || 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400';

  const items1 = (snapshot.items || []).filter(i => i.vendor_num !== 2);
  const items2 = (snapshot.items || []).filter(i => i.vendor_num === 2);
  const total1 = items1.reduce((s, i) => s + (Number(i.total || i.harga) || 0), 0);
  const has2VendorSnap = !!(snapshot.vendor2 && items2.length > 0);

  const [rejectReason, setRejectReason] = useState('');
  const [showReject,   setShowReject]   = useState(false);
  const [actLoading,   setActLoading]   = useState('');

  const act = async (type, arg) => {
    setActLoading(type);
    try {
      if (type === 'verify')  await revisionAPI.verifySnapshot(snapshot.id);
      if (type === 'approve') await revisionAPI.approveSnapshot(snapshot.id);
      if (type === 'reject')  await revisionAPI.rejectSnapshot(snapshot.id, { alasan_tolak: arg });
      toast.success(
        type === 'approve' ? 'Revisi disetujui!' :
        type === 'verify'  ? 'Revisi diverifikasi' : 'Revisi ditolak'
      );
      onAction();
      setShowReject(false);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Terjadi kesalahan');
    }
    setActLoading('');
  };

  // Hak verifikasi/persetujuan mengikuti profil alur cabang (dari backend: sub.workflow).
  // Fallback ke aturan lama bila workflow belum tersedia (mis. backend lama).
  const wf              = sub?.workflow;
  const isPARSnap       = sub?.type === 'PAR';
  const kepalaOpOrAdmin = user.jabatan === 'Kepala Operasional' || user.role === 'Admin';
  const hrgaDanaSosial  = user.jabatan === 'HRGA' && sub?.jenis_pembelian === 'Beban Dana Sosial';
  // Langkah verifikasi revisi hanya ada bila alur cabang memakai verifikasi.
  const canVerify  = (wf ? (wf.perlu_verifikasi && wf.user_verifikasi_snapshot)
    : ((isPARSnap ? kepalaOpOrAdmin : user.role === 'Verifikator') || hrgaDanaSosial)) && snapshot.status === 'submitted';
  // Setujui: dari 'terverifikasi'; atau langsung dari 'submitted' bila alur tanpa
  // verifikasi (mis. PAR). Pada alur tanpa approval, finalisasi terjadi di verifikasi
  // (snapshot tak pernah ke 'terverifikasi') — tombol ini hanya utk snapshot lama.
  const canApprove = (wf ? wf.user_setujui_snapshot
    : ((isPARSnap ? kepalaOpOrAdmin : user.role === 'Approval')    || hrgaDanaSosial))
    && (snapshot.status === 'terverifikasi' || (wf && !wf.perlu_verifikasi && snapshot.status === 'submitted'));

  return (
    <div className="space-y-4">
      {/* Reject Modal */}
      {showReject && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl p-6 max-w-sm w-full shadow-2xl">
            <h3 className="text-base font-bold text-slate-800 dark:text-slate-100 mb-3">Alasan Penolakan</h3>
            <textarea value={rejectReason} onChange={e => setRejectReason(e.target.value)}
              rows={4} placeholder="Tuliskan alasan penolakan..."
              className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-500 text-sm outline-none resize-none focus:border-red-400 mb-4"/>
            <div className="flex gap-2.5">
              <Button variant="secondary" className="flex-1" onClick={() => setShowReject(false)}>Batal</Button>
              <Button variant="danger" className="flex-1" onClick={() => act('reject', rejectReason)}
                loading={actLoading === 'reject'}>Tolak</Button>
            </div>
          </div>
        </div>
      )}

      {/* Status badge */}
      <div className={`rounded-2xl p-3 border flex items-center gap-2 ${
        snapshot.status === 'draft'         ? 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700' :
        snapshot.status === 'submitted'     ? 'bg-amber-50 dark:bg-amber-500/10 border-amber-200 dark:border-amber-500/30' :
        snapshot.status === 'terverifikasi' ? 'bg-blue-50 dark:bg-blue-500/10 border-blue-200 dark:border-blue-500/30' :
        snapshot.status === 'disetujui'     ? 'bg-emerald-50 dark:bg-emerald-500/10 border-emerald-200 dark:border-emerald-500/30' :
        'bg-red-50 dark:bg-red-500/10 border-red-200 dark:border-red-500/30'
      }`}>
        <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${sc}`}>
          {SNAP_STATUS_LABEL[snapshot.status]}
        </span>
        {snapshot.diminta_oleh_user && (
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Diminta: {snapshot.diminta_oleh_user.name} · {fmtDate(snapshot.diminta_at)}
          </p>
        )}
      </div>

      {/* Catatan revisi */}
      {snapshot.alasan_revisi && (
        <div className="bg-purple-50 dark:bg-purple-500/10 border border-purple-200 dark:border-purple-500/30 rounded-2xl p-3">
          <p className="text-[10px] font-bold text-purple-600 dark:text-purple-400 uppercase mb-1">Catatan Permintaan Revisi</p>
          <p className="text-sm text-purple-700 dark:text-purple-300">{snapshot.alasan_revisi}</p>
        </div>
      )}

      {/* Action: Verifikator */}
      {canVerify && (
        <div className="bg-blue-50 dark:bg-blue-500/10 border border-blue-200 dark:border-blue-500/30 rounded-2xl p-4 flex items-center justify-between gap-3">
          <div>
            <p className="text-sm font-bold text-blue-800 dark:text-blue-300">Perlu Verifikasi Anda</p>
            <p className="text-xs text-blue-400 mt-0.5">Periksa perubahan data revisi ini</p>
          </div>
          <Button variant="info" onClick={() => act('verify')} loading={actLoading === 'verify'}>
            Verifikasi
          </Button>
        </div>
      )}

      {/* Action: Approval */}
      {canApprove && (
        <div className="bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 rounded-2xl p-4">
          <p className="text-sm font-bold text-amber-800 dark:text-amber-300 mb-3">Menunggu Keputusan Anda</p>
          <div className="flex gap-2.5">
            <Button variant="danger"  className="flex-1" onClick={() => setShowReject(true)}>✗ Tolak</Button>
            <Button variant="success" className="flex-1" onClick={() => act('approve')}
              loading={actLoading === 'approve'}>✓ Setujui</Button>
          </div>
        </div>
      )}

      {/* Alasan tolak */}
      {snapshot.status === 'ditolak' && snapshot.alasan_tolak && (
        <div className="bg-red-50 dark:bg-red-500/10 border border-red-200 dark:border-red-500/30 rounded-2xl p-3">
          <p className="text-[10px] font-bold text-red-500 uppercase mb-1">Alasan Penolakan</p>
          <p className="text-sm text-red-700 dark:text-red-300">{snapshot.alasan_tolak}</p>
        </div>
      )}

      {/* Data vendor */}
      <Card padding={false}>
        <p className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest px-4 pt-3 pb-2">
          Data Revisi ke-{snapshot.revision_number}
        </p>
        {[
          ['Alasan',    snapshot.alasan],
          ...(snapshot.alasan_type            ? [['Type',              snapshot.alasan_type]]            : []),
          ...(snapshot.batas_waktu_dana       ? [['Batas Waktu Dana',  /^\d+$/.test(String(snapshot.batas_waktu_dana).trim()) ? `${snapshot.batas_waktu_dana} Hari` : snapshot.batas_waktu_dana]] : []),
          ...(snapshot.batas_akhir_pembayaran ? [['Batas Akhir Bayar', fmtDate(snapshot.batas_akhir_pembayaran)]] : []),
          ...(snapshot.pph23 ? [['Pph23', snapshot.pph23]] : []),
          ['Vendor 1',  snapshot.vendor],
          ...(snapshot.npwp            ? [['NPWP Vendor 1',  snapshot.npwp]]            : []),
          ...(snapshot.rekening_tujuan ? [['Rekening',        snapshot.rekening_tujuan]] : []),
          ...(snapshot.vendor2         ? [['Vendor 2',        snapshot.vendor2]]         : []),
          ...(snapshot.npwp2           ? [['NPWP Vendor 2',   snapshot.npwp2]]           : []),
        ].map(([k, v], i) => (
          <div key={k} className={`flex justify-between gap-4 px-4 py-2.5 ${i > 0 ? 'border-t border-slate-50 dark:border-slate-800' : ''}`}>
            <span className="text-xs text-slate-400 dark:text-slate-500 flex-shrink-0">{k}</span>
            <span className="text-xs font-semibold text-slate-700 dark:text-slate-200 text-right whitespace-pre-line">{v || '—'}</span>
          </div>
        ))}
      </Card>

      {/* v29: 2 vendor → dua kolom (vendor + item + riwayat) */}
      {has2VendorSnap ? (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 items-start">
          {[
            { v: 1, nama: snapshot.vendor,  npwp: snapshot.npwp,  rek: snapshot.rekening_tujuan,  its: items1, riw: snapshot.riwayat },
            { v: 2, nama: snapshot.vendor2, npwp: snapshot.npwp2, rek: snapshot.rekening_tujuan2, its: items2, riw: snapshot.riwayat2 },
          ].map(d => {
            const totV    = d.its.reduce((s, i) => s + (Number(i.total || i.harga) || 0), 0);
            const dipilih = sub?.vendor_pilihan === d.v;
            const redup   = !!sub?.vendor_pilihan && !dipilih;
            return (
              <Card key={d.v} padding={false} className={`${redup ? 'opacity-50' : ''} ${dipilih ? 'ring-1 ring-emerald-300 dark:ring-emerald-500/40' : ''} transition-opacity`}>
                <div className={`px-4 py-3 border-b border-slate-50 dark:border-slate-800 ${dipilih ? 'bg-emerald-50 dark:bg-emerald-500/10' : ''}`}>
                  <div className="flex items-center gap-2 mb-1.5">
                    <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded-full flex-shrink-0 ${
                      d.v === 1 ? 'bg-blue-100 dark:bg-blue-500/10 text-blue-600 dark:text-blue-400' : 'bg-orange-100 dark:bg-orange-500/10 text-orange-600 dark:text-orange-400'
                    }`}>V{d.v}</span>
                    <p className="text-sm font-bold text-slate-800 dark:text-slate-100 truncate flex-1 min-w-0">{d.nama || '—'}</p>
                    {dipilih && <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-emerald-500 text-white flex-shrink-0">DIPILIH</span>}
                  </div>
                  <div className="space-y-0.5">
                    <div className="flex justify-between gap-3">
                      <span className="text-[11px] text-slate-400 dark:text-slate-500 flex-shrink-0">NPWP/KTP</span>
                      <span className="text-[11px] text-slate-600 dark:text-slate-300 text-right">{d.npwp || '—'}</span>
                    </div>
                    <div className="flex justify-between gap-3">
                      <span className="text-[11px] text-slate-400 dark:text-slate-500 flex-shrink-0">Rekening</span>
                      <span className="text-[11px] text-slate-600 dark:text-slate-300 text-right whitespace-pre-line">{d.rek || '—'}</span>
                    </div>
                  </div>
                </div>

                <p className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest px-4 pt-3 pb-1.5">Rincian Item</p>
                {d.its.length === 0 && <p className="px-4 pb-3 text-xs text-slate-400 dark:text-slate-500">—</p>}
                {d.its.map((item, i) => (
                  <div key={item.id || i} className="px-4 py-2 border-b border-slate-50 dark:border-slate-800">
                    <p className="text-[13px] text-slate-700 dark:text-slate-200 leading-snug mb-0.5">{item.penjelasan}</p>
                    <div className="flex justify-between">
                      <span className="text-[11px] text-slate-400 dark:text-slate-500">{Number(item.harga) > 0 ? `${item.satuan} × ${fmtCurrency(item.harga)}` : item.satuan}</span>
                      <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">{fmtCurrency(item.total || item.harga)}</span>
                    </div>
                  </div>
                ))}
                <div className={`flex justify-between px-4 py-2.5 border-b border-slate-50 dark:border-slate-800 ${dipilih ? 'bg-emerald-50/60 dark:bg-emerald-500/5' : ''}`}>
                  <span className="text-xs font-bold text-slate-600 dark:text-slate-300">Total</span>
                  <span className={`text-sm font-bold ${dipilih ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-700 dark:text-slate-200'}`}>{fmtCurrency(totV)}</span>
                </div>

                <p className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest px-4 pt-3 pb-1.5">Riwayat</p>
                <p className="px-4 pb-3 text-xs text-slate-600 dark:text-slate-300 leading-relaxed whitespace-pre-line">{(d.riw || '').trim() || '—'}</p>
              </Card>
            );
          })}
        </div>
      ) : (
        <>
      {/* Riwayat */}
      {snapshot.riwayat && (
        <Card>
          <p className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest mb-2">Riwayat</p>
          <p className="text-sm text-slate-700 dark:text-slate-200 leading-relaxed whitespace-pre-line">{snapshot.riwayat}</p>
        </Card>
      )}

      {items1.length > 0 && (
        <Card padding={false}>
          <p className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest px-4 pt-3 pb-2">
            Rincian Item
          </p>
          {[
            ...items1.map(i => ({ ...i, _v: 1 })),
            ...items2.map(i => ({ ...i, _v: 2 })),
          ].map((item, i, arr) => (
            <div key={item.id || i} className={`px-4 py-3 ${i < arr.length - 1 ? 'border-b border-slate-50 dark:border-slate-800' : ''}`}>
              <div className="flex items-start gap-2 mb-1">
                {items2.length > 0 && (
                  <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded-full flex-shrink-0 mt-0.5 ${
                    item._v === 1 ? 'bg-blue-100 dark:bg-blue-500/10 text-blue-600 dark:text-blue-400' : 'bg-orange-100 dark:bg-orange-500/10 text-orange-600 dark:text-orange-400'
                  }`}>V{item._v}</span>
                )}
                <p className="text-sm font-medium text-slate-700 dark:text-slate-200 leading-relaxed">{item.penjelasan}</p>
              </div>
              {Number(item.diskon) > 0 ? (
                <>
                  <div className="flex justify-between text-xs text-slate-500 dark:text-slate-400 mb-0.5">
                    <span>{item.satuan} × {fmtCurrency(item.harga)}</span>
                    <span>{fmtCurrency((Number(item.total)||0) + (Number(item.diskon)||0))}</span>
                  </div>
                  <div className="flex justify-between text-[11px] text-rose-500 mb-0.5">
                    <span>Diskon</span>
                    <span>− {fmtCurrency(item.diskon)}</span>
                  </div>
                  <div className="flex justify-between border-t border-slate-50 dark:border-slate-800 pt-1">
                    <span className="text-xs text-slate-500 dark:text-slate-400">Subtotal</span>
                    <span className="text-xs font-bold text-slate-600 dark:text-slate-300">{fmtCurrency(item.total || item.harga)}</span>
                  </div>
                </>
              ) : (
                <div className="flex justify-between">
                  <span className="text-xs text-slate-400 dark:text-slate-500">{Number(item.harga) > 0 ? `${item.satuan} × ${fmtCurrency(item.harga)}` : item.satuan}</span>
                  <span className="text-xs font-bold text-slate-600 dark:text-slate-300">{fmtCurrency(item.total || item.harga)}</span>
                </div>
              )}
            </div>
          ))}
          {Number(snapshot.ppn) > 0 && (
            <div className="flex justify-between px-4 py-2 border-t border-slate-50 dark:border-slate-800">
              <span className="text-xs text-slate-500 dark:text-slate-400">Ppn</span>
              <span className="text-xs font-bold text-emerald-600 dark:text-emerald-400">+ {fmtCurrency(snapshot.ppn)}</span>
            </div>
          )}
          <div className="flex justify-between px-4 py-3 bg-amber-50 dark:bg-amber-500/10 border-t border-amber-100 dark:border-amber-500/20">
            <span className="text-sm font-extrabold text-amber-800 dark:text-amber-300">TOTAL</span>
            <span className="text-base font-black text-amber-500">{fmtCurrency(snapshot.total_harga)}</span>
          </div>
        </Card>
      )}

        </>
      )}

      {/* Tanda tangan revisi */}
      <Card>
        <p className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest mb-3">
          Tanda Tangan Revisi ke-{snapshot.revision_number}
        </p>
        <div className="grid grid-cols-3 gap-2">
          {[
            { label: 'Pemohon',     name: sub?.pemohon?.name,              done: snapshot.status !== 'draft' },
            { label: 'Verifikator', name: snapshot.verifikator_user?.name, done: ['terverifikasi', 'disetujui'].includes(snapshot.status) },
            { label: 'Approval',
              name:    (wf && !wf.perlu_approval) ? 'Tanpa persetujuan' : snapshot.approver_user?.name,
              done:    (wf && !wf.perlu_approval) ? false : ['disetujui', 'ditolak'].includes(snapshot.status),
              isReject: snapshot.status === 'ditolak' },
          ].map((sig, i) => (
            <div key={i} className={`text-center p-2.5 rounded-xl border ${
              sig.done ? sig.isReject ? 'bg-red-50 dark:bg-red-500/10 border-red-100 dark:border-red-500/20' : 'bg-emerald-50 dark:bg-emerald-500/10 border-emerald-100 dark:border-emerald-500/20'
                       : 'bg-slate-50 dark:bg-slate-800/60 border-slate-100 dark:border-slate-800'
            }`}>
              <p className="text-[9px] text-slate-400 dark:text-slate-500 mb-1.5">{sig.label}</p>
              <div className={`w-8 h-8 rounded-full mx-auto mb-1.5 flex items-center justify-center ${
                sig.done ? sig.isReject ? 'bg-red-500' : 'bg-emerald-500' : 'bg-slate-200 dark:bg-slate-700'
              }`}>
                {sig.done
                  ? <Check size={12} className="text-white"/>
                  : <User size={10} className="text-slate-400 dark:text-slate-500"/>
                }
              </div>
              <p className={`text-[10px] font-bold ${
                sig.done ? sig.isReject ? 'text-red-700 dark:text-red-300' : 'text-emerald-700 dark:text-emerald-300' : 'text-slate-400 dark:text-slate-500'
              }`}>{sig.name || 'Menunggu...'}</p>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}

/* ── PANEL NOTA + BAYAR + TUTUP ──────────────────────────────── */
function PaymentPanel({ sub, user, onRefresh }) {
  const [notas,     setNotas]    = useState([]);
  const [lightbox,  setLightbox] = useState(null);
  const [saving,    setSaving]   = useState('');
  const [notaKet,   setNotaKet]  = useState('');
  // Mode koreksi pencatatan DP / pembayaran (bila ada salah input)
  const [editDP,  setEditDP]  = useState(false);
  const [editPay, setEditPay] = useState(false);
  const [modeKekurangan, setModeKekurangan] = useState(false); // v33: catat pembayaran kekurangan (TAMBAH)
  const [payDate,   setPayDate]  = useState('');
  const [payTime,   setPayTime]  = useState('');
  const [payJumlah, setPayJumlah]= useState('');
  const [payCat,    setPayCat]   = useState('');
  const [dpDate,    setDpDate]   = useState('');
  const [dpTime,    setDpTime]   = useState('');
  const [dpJumlah,  setDpJumlah] = useState('');
  const [dpCat,     setDpCat]    = useState('');
  const [closeCat,  setCloseCat] = useState('');
  const notaRef = useRef();

  useEffect(() => { loadNotas(); }, [sub.id]);

  const loadNotas = async () => {
    try {
      const { data } = await revisionAPI.listNota(sub.id);
      setNotas(data.data || []);
    } catch {}
  };

  const handleNota = async e => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) { toast.error('Maks 10MB'); return; }
    setSaving('nota');
    try {
      const reader = new FileReader();
      reader.readAsDataURL(file);
      await new Promise(res => { reader.onload = res; });
      await revisionAPI.uploadNota(sub.id, {
        fileName: file.name, fileData: reader.result,
        fileType: file.type, keterangan: notaKet,
      });
      await loadNotas();
      await onRefresh();
      toast.success('Nota berhasil diupload!');
    } catch (err) {
      toast.error(err.response?.data?.error || 'Gagal upload nota');
    }
    setSaving('');
    e.target.value = '';
  };

  const handleDP = async () => {
    if (!dpDate || !dpJumlah) { toast.error('Tanggal dan jumlah DP wajib diisi'); return; }
    setSaving('dp');
    try {
      const tgl = new Date(`${dpDate}T${dpTime || '00:00'}:00+07:00`).toISOString();
      await revisionAPI.recordDP(sub.id, {
        is_koreksi: editDP,
        tanggal_dp: tgl, jumlah_dp: dpJumlah, catatan_dp: dpCat,
      });
      await onRefresh();
      toast.success(editDP ? 'DP berhasil dikoreksi!' : 'DP dicatat!');
      setEditDP(false);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Gagal mencatat DP');
    }
    setSaving('');
  };

  const handlePay = async () => {
    if (!payDate || !payJumlah) { toast.error('Tanggal dan jumlah wajib diisi'); return; }
    setSaving('pay');
    try {
     const tgl = new Date(`${payDate}T${payTime || '00:00'}:00+07:00`).toISOString();
      await revisionAPI.recordPayment(sub.id, {
        is_koreksi: editPay && !modeKekurangan,
        is_kekurangan: modeKekurangan,
        tanggal_bayar: tgl, jumlah_bayar: payJumlah, catatan_bayar: payCat,
      });
      await onRefresh();
      toast.success(modeKekurangan ? 'Pembayaran kekurangan dicatat!' : (editPay ? 'Pembayaran berhasil dikoreksi!' : 'Pembayaran dicatat!'));
      setEditPay(false); setModeKekurangan(false);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Gagal mencatat pembayaran');
    }
    setSaving('');
  };

  const handleClose = async () => {
    setSaving('close');
    try {
      await revisionAPI.close(sub.id, { catatan_tutup: closeCat });
      await onRefresh();
      toast.success('Pengajuan ditutup ke Draft!');
    } catch (err) {
      toast.error(err.response?.data?.error || 'Gagal menutup pengajuan');
    }
    setSaving('');
  };

  const canClose    = sub.nota_url && sub.tanggal_bayar && sub.jumlah_bayar > 0;
  const isAA        = ['Approval', 'Admin'].includes(user.role);
  // v34: Verifikator kini boleh mencatat DP/pembayaran & menutup pengajuan (bukan hanya lihat).
  const canBayar    = isAA || user.role === 'Verifikator';
// v20: yang boleh hapus nota = Approval/Admin atau Operasional pemohon asli
  const canManageNota = isAA || (user.role === 'Operasional' && sub.pemohon_id === user.id);
  // Pemohon (non Admin/Approval) tidak boleh menghapus nota TERAKHIR pada pengajuan
  // yang sudah dibayar — cegah kebocoran fitur request bayar. Admin/Approval bebas.
  const isOwnerOpOnly = !isAA && user.role === 'Operasional' && sub.pemohon_id === user.id;
  const lockLastNota  = isOwnerOpOnly && !!sub.tanggal_bayar && notas.length <= 1;

  const handleDeleteNota = async (n) => {
    if (!window.confirm(`Hapus nota "${n.file_name}"? Tindakan ini tidak bisa dibatalkan.`)) return;
    setSaving('delnota-' + n.id);
    try {
      await revisionAPI.deleteNota(n.id);
      await loadNotas();
      await onRefresh();
      toast.success('Nota dihapus');
    } catch (err) {
      toast.error(err.response?.data?.error || 'Gagal menghapus nota');
    }
    setSaving('');
  };
  
  const isDiSetujui = sub.status === 'Disetujui';
  const isSelesai   = sub.status === 'Selesai';
  // v35: total dibayar = DP (uang muka) + pelunasan. Keduanya bucket terpisah,
  // jadi sisa/kurang bayar HARUS menghitung keduanya agar DP tidak terabaikan.
  const totalDibayar = (Number(sub.jumlah_dp) || 0) + (Number(sub.jumlah_bayar) || 0);
  // v33: kekurangan bayar (mis. akibat revisi harga NAIK setelah dibayar)
  const sisaKurang  = Math.max(0, (Number(sub.total_harga) || 0) - totalDibayar);
  const adaKekurangan = !!sub.tanggal_bayar && (Number(sub.jumlah_bayar) || 0) > 0 && sisaKurang > 0;

  return (
    <div className="space-y-4">
      {lightbox && <Lightbox photo={lightbox} onClose={() => setLightbox(null)}/>}

      {/* Nota */}
      <Card padding={false}>
        <div className="px-4 py-3 border-b border-slate-50 dark:border-slate-800 flex items-center gap-2">
          <FileText size={14} className="text-amber-500"/>
          <p className="text-sm font-bold text-slate-700 dark:text-slate-200">Nota Pembayaran</p>
          {sub.nota_url
            ? <span className="text-[10px] font-bold bg-emerald-100 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 px-2 py-0.5 rounded-full ml-auto">✓ Ada</span>
            : isDiSetujui
              ? <span className="text-[10px] font-bold bg-red-100 dark:bg-red-500/10 text-red-600 dark:text-red-400 px-2 py-0.5 rounded-full ml-auto">Wajib</span>
              : null
          }
        </div>

        {notas.length > 0 && (
          <div className="p-3 space-y-2">
            {notas.map(n => (
              <div key={n.id} className="flex items-center gap-3 p-2.5 bg-slate-50 dark:bg-slate-800/60 rounded-xl border border-slate-200 dark:border-slate-700">
                <FileText size={16} className="text-amber-400 flex-shrink-0"/>
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-semibold text-slate-700 dark:text-slate-200 truncate">{n.file_name}</p>
                  {n.keterangan && <p className="text-[10px] text-slate-400 dark:text-slate-500">{n.keterangan}</p>}
                  <p className="text-[10px] text-slate-300 dark:text-slate-600">{fmtDateTime(n.created_at)}</p>
                </div>
                <div className="flex gap-1.5">
                  <button onClick={() => setLightbox(n)}
                    className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800/60">
                    <Eye size={12} className="text-slate-500 dark:text-slate-400"/>
                  </button>
                  <a href={n.file_url} download={n.file_name} target="_blank" rel="noreferrer"
                    className="p-1.5 rounded-lg bg-amber-500 hover:bg-amber-600">
                    <Download size={12} className="text-white"/>
                  </a>
                  {canManageNota && (
                    lockLastNota ? (
                      <span title="Nota terakhir pada pengajuan yang sudah dibayar tidak bisa dihapus. Upload nota pengganti dulu, atau minta Admin/Approval."
                        className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 opacity-60 cursor-not-allowed">
                        <Lock size={12} className="text-slate-400"/>
                      </span>
                    ) : (
                      <button onClick={() => handleDeleteNota(n)} disabled={saving === 'delnota-' + n.id}
                        className="p-1.5 rounded-lg border border-red-200 dark:border-red-500/30 hover:bg-red-50 dark:hover:bg-red-500/10 disabled:opacity-50">
                        <Trash2 size={12} className="text-red-500"/>
                      </button>
                    )
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        {isDiSetujui && !isSelesai && (
          <div className="p-3 border-t border-slate-50 dark:border-slate-800">
            <input type="text" value={notaKet} onChange={e => setNotaKet(e.target.value)}
              placeholder="Keterangan nota (opsional)..."
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-500 text-sm outline-none focus:border-amber-400 mb-2"/>
            <input ref={notaRef} type="file" accept="image/*,.pdf" className="hidden" onChange={handleNota}/>
            <button onClick={() => notaRef.current?.click()} disabled={saving === 'nota'}
              className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl border-2 border-dashed border-amber-300 dark:border-amber-500/40 hover:border-amber-500 text-amber-600 dark:text-amber-400 text-sm font-semibold transition-colors disabled:opacity-50">
              {saving === 'nota'
                ? <Loader size={14} className="animate-spin"/>
                : <Upload size={14}/>
              }
              Upload Nota Pembayaran
            </button>
          </div>
        )}
      </Card>

      {/* Rincian Pembayaran — READ-ONLY untuk role yang tidak boleh mencatat (mis. Operasional).
          Approval/Admin/Verifikator memakai kartu "Catat DP/Pembayaran" di bawah untuk mengubah. */}
      {!canBayar && (isDiSetujui || isSelesai) && (
        <Card>
          <div className="flex items-center gap-2 mb-3">
            <CreditCard size={15} className="text-emerald-500"/>
            <p className="text-sm font-bold text-slate-700 dark:text-slate-200">Rincian Pembayaran</p>
            <span className="text-[10px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 px-2 py-0.5 rounded-full ml-auto">lihat saja</span>
          </div>

          {!sub.tanggal_dp && !sub.tanggal_bayar ? (
            <div className="bg-slate-50 dark:bg-slate-800/60 rounded-xl p-3">
              <p className="text-xs text-slate-500 dark:text-slate-400">Belum ada pembayaran yang dicatat.</p>
            </div>
          ) : (
            <div className="space-y-2">
              {sub.tanggal_dp && (
                <div className="bg-amber-50 dark:bg-amber-500/10 rounded-xl p-3 space-y-1">
                  <p className="text-[10px] font-bold text-amber-600 dark:text-amber-400 uppercase tracking-wide">DP (Uang Muka)</p>
                  <p className="text-xs text-amber-600 dark:text-amber-400">Tanggal: <strong>{fmtDateTime(sub.tanggal_dp)}</strong></p>
                  <p className="text-xs text-amber-600 dark:text-amber-400">Jumlah: <strong>{fmtCurrency(sub.jumlah_dp)}</strong></p>
                  {sub.catatan_dp && <p className="text-xs text-amber-600 dark:text-amber-400">Catatan: {sub.catatan_dp}</p>}
                </div>
              )}
              {sub.tanggal_bayar && (
                <div className="bg-emerald-50 dark:bg-emerald-500/10 rounded-xl p-3 space-y-1">
                  <p className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400 uppercase tracking-wide">Pembayaran</p>
                  <p className="text-xs text-emerald-600 dark:text-emerald-400">Tanggal: <strong>{fmtDateTime(sub.tanggal_bayar)}</strong></p>
                  <p className="text-xs text-emerald-600 dark:text-emerald-400">Jumlah: <strong>{fmtCurrency(sub.jumlah_bayar)}</strong></p>
                  {sub.catatan_bayar && <p className="text-xs text-emerald-600 dark:text-emerald-400">Catatan: {sub.catatan_bayar}</p>}
                </div>
              )}
              {adaKekurangan && (
                <div className="bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 rounded-xl p-3">
                  <p className="text-xs font-bold text-amber-700 dark:text-amber-300">Kurang bayar: {fmtCurrency(sisaKurang)}</p>
                  <p className="text-[10px] text-amber-600 dark:text-amber-400 mt-0.5">
                    Total kini {fmtCurrency(sub.total_harga)}, sudah dibayar {fmtCurrency(totalDibayar)}.
                  </p>
                </div>
              )}
            </div>
          )}
        </Card>
      )}

      {/* Catat DP (opsional) */}
      {isDiSetujui && !isSelesai && canBayar && (
        <Card>
          <div className="flex items-center gap-2 mb-3">
            <CreditCard size={15} className="text-amber-500"/>
            <p className="text-sm font-bold text-slate-700 dark:text-slate-200">Catat DP (Uang Muka)</p>
            <span className="text-[10px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 px-2 py-0.5 rounded-full">opsional</span>
            {sub.tanggal_dp && !editDP && (
              <div className="flex items-center gap-2 ml-auto">
                <span className="text-[10px] font-bold bg-amber-100 dark:bg-amber-500/10 text-amber-700 dark:text-amber-300 px-2 py-0.5 rounded-full">✓ Tercatat</span>
                <button onClick={() => {
                    setDpDate(sub.tanggal_dp ? sub.tanggal_dp.slice(0,10) : '');
                    setDpTime(sub.tanggal_dp ? new Date(sub.tanggal_dp).toTimeString().slice(0,5) : '');
                    setDpJumlah(sub.jumlah_dp ? String(sub.jumlah_dp) : '');
                    setDpCat(sub.catatan_dp || '');
                    setEditDP(true);
                  }}
                  className="text-[10px] font-bold text-amber-600 dark:text-amber-400 hover:text-amber-700 dark:hover:text-amber-300 underline">
                  ✏️ Edit
                </button>
              </div>
            )}
          </div>

          {sub.tanggal_dp && !editDP ? (
            <div className="bg-amber-50 dark:bg-amber-500/10 rounded-xl p-3 space-y-1">
              <p className="text-xs text-amber-600 dark:text-amber-400">Tanggal DP: <strong>{fmtDateTime(sub.tanggal_dp)}</strong></p>
              <p className="text-xs text-amber-600 dark:text-amber-400">Jumlah DP: <strong>{fmtCurrency(sub.jumlah_dp)}</strong></p>
              {sub.catatan_dp && <p className="text-xs text-amber-600 dark:text-amber-400">Catatan: {sub.catatan_dp}</p>}
              {sub.total_harga > 0 && (
                <p className="text-xs text-slate-500 dark:text-slate-400 pt-1 border-t border-amber-100 dark:border-amber-500/20">
                  Sisa dari total {fmtCurrency(sub.total_harga)}: <strong>{fmtCurrency(Math.max(0, (sub.total_harga||0) - (sub.jumlah_dp||0)))}</strong>
                </p>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1.5">Tanggal DP *</label>
                  <input type="date" value={dpDate} onChange={e => setDpDate(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-500 text-sm outline-none focus:border-amber-400"/>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1.5">Jam DP</label>
                  <input type="time" value={dpTime} onChange={e => setDpTime(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-500 text-sm outline-none focus:border-amber-400"/>
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1.5">Jumlah DP (Rp) *</label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs text-slate-400 dark:text-slate-500">Rp</span>
                  <input type="number" value={dpJumlah} onChange={e => setDpJumlah(e.target.value)}
                    placeholder="0"
                    className="w-full pl-8 pr-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-500 text-sm outline-none focus:border-amber-400"/>
                </div>
              </div>
              <textarea value={dpCat} onChange={e => setDpCat(e.target.value)} rows={2}
                placeholder="Catatan DP (opsional)..."
                className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-500 text-sm outline-none resize-none focus:border-amber-400"/>
              {editDP && (
                <p className="text-[10px] text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-500/10 rounded-lg px-2.5 py-1.5">
                  ✏️ Mode koreksi — menyimpan akan <b>menimpa</b> data DP sebelumnya. Perubahan tercatat di log audit.
                </p>
              )}
              <div className="flex gap-2.5">
                {editDP && (
                  <Button variant="secondary" className="flex-1" onClick={() => setEditDP(false)} disabled={saving === 'dp'}>
                    Batal
                  </Button>
                )}
                <Button variant="secondary" className="flex-1" onClick={handleDP}
                  loading={saving === 'dp'} disabled={!dpDate || !dpJumlah}>
                  💵 {editDP ? 'Simpan Koreksi DP' : 'Simpan DP'}
                </Button>
              </div>
            </div>
          )}
        </Card>
      )}

      {/* Catat Pembayaran */}
      {isDiSetujui && !isSelesai && canBayar && (
        <Card>
          <div className="flex items-center gap-2 mb-3">
            <CreditCard size={15} className="text-emerald-500"/>
            <p className="text-sm font-bold text-slate-700 dark:text-slate-200">Catat Pembayaran</p>
            {sub.tanggal_bayar && !editPay && (
              <div className="flex items-center gap-2 ml-auto">
                <span className="text-[10px] font-bold bg-emerald-100 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 px-2 py-0.5 rounded-full">
                  ✓ Tercatat
                </span>
                <button onClick={() => {
                    setPayDate(sub.tanggal_bayar ? sub.tanggal_bayar.slice(0,10) : '');
                    setPayTime(sub.tanggal_bayar ? new Date(sub.tanggal_bayar).toTimeString().slice(0,5) : '');
                    setPayJumlah(sub.jumlah_bayar ? String(sub.jumlah_bayar) : '');
                    setPayCat(sub.catatan_bayar || '');
                    setEditPay(true);
                  }}
                  className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400 hover:text-emerald-700 dark:hover:text-emerald-300 underline">
                  ✏️ Edit
                </button>
              </div>
            )}
          </div>

          {sub.tanggal_bayar && !editPay && !modeKekurangan ? (
            <div className="space-y-2">
              <div className="bg-emerald-50 dark:bg-emerald-500/10 rounded-xl p-3 space-y-1">
                <p className="text-xs text-emerald-600 dark:text-emerald-400">Tanggal: <strong>{fmtDateTime(sub.tanggal_bayar)}</strong></p>
                <p className="text-xs text-emerald-600 dark:text-emerald-400">Jumlah: <strong>{fmtCurrency(sub.jumlah_bayar)}</strong></p>
                {sub.catatan_bayar && <p className="text-xs text-emerald-600 dark:text-emerald-400">Catatan: {sub.catatan_bayar}</p>}
              </div>
              {adaKekurangan && (
                <div className="bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 rounded-xl p-3">
                  <p className="text-xs font-bold text-amber-700 dark:text-amber-300 mb-0.5">
                    Kurang bayar: {fmtCurrency(sisaKurang)}
                  </p>
                  <p className="text-[10px] text-amber-600 dark:text-amber-400 mb-2">
                    Total kini {fmtCurrency(sub.total_harga)}, sudah dibayar {fmtCurrency(totalDibayar)}{(Number(sub.jumlah_dp) || 0) > 0 ? ` (DP ${fmtCurrency(sub.jumlah_dp)} + ${fmtCurrency(sub.jumlah_bayar)})` : ' (kemungkinan akibat revisi harga)'}.
                  </p>
                  <button onClick={() => { setModeKekurangan(true); setPayDate(''); setPayTime(''); setPayJumlah(String(sisaKurang)); setPayCat(''); }}
                    className="w-full py-2 rounded-lg bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold transition-colors">
                    + Catat Pembayaran Kekurangan
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1.5">Tanggal Bayar *</label>
                  <input type="date" value={payDate} onChange={e => setPayDate(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-500 text-sm outline-none focus:border-emerald-400"/>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1.5">Jam Bayar</label>
                  <input type="time" value={payTime} onChange={e => setPayTime(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-500 text-sm outline-none focus:border-emerald-400"/>
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1.5">Jumlah Dibayar (Rp) *</label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs text-slate-400 dark:text-slate-500">Rp</span>
                  <input type="number" value={payJumlah} onChange={e => setPayJumlah(e.target.value)}
                    placeholder={String(sub.total_harga || 0)}
                    className="w-full pl-8 pr-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-500 text-sm outline-none focus:border-emerald-400"/>
                </div>
              </div>
              <textarea value={payCat} onChange={e => setPayCat(e.target.value)} rows={2}
                placeholder="Catatan pembayaran (opsional)..."
                className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-500 text-sm outline-none resize-none focus:border-emerald-400"/>
              {editPay && !modeKekurangan && (
                <p className="text-[10px] text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-500/10 rounded-lg px-2.5 py-1.5">
                  ✏️ Mode koreksi — menyimpan akan <b>menimpa</b> data pembayaran sebelumnya. Perubahan tercatat di log audit.
                </p>
              )}
              {modeKekurangan && (
                <p className="text-[10px] text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-500/10 rounded-lg px-2.5 py-1.5">
                  + Mode kekurangan — nominal ini <b>ditambahkan</b> ke pembayaran sebelumnya ({fmtCurrency(sub.jumlah_bayar)}). Tercatat terpisah di log audit.
                </p>
              )}
              <div className="flex gap-2.5">
                {(editPay || modeKekurangan) && (
                  <Button variant="secondary" className="flex-1" onClick={() => { setEditPay(false); setModeKekurangan(false); }} disabled={saving === 'pay'}>
                    Batal
                  </Button>
                )}
                <Button variant="success" className="flex-1" onClick={handlePay}
                  loading={saving === 'pay'} disabled={!payDate || !payJumlah}>
                  💰 {modeKekurangan ? 'Simpan Kekurangan' : (editPay ? 'Simpan Koreksi' : 'Simpan Data Pembayaran')}
                </Button>
              </div>
            </div>
          )}
        </Card>
      )}

      {/* Tutup Pengajuan */}
      {isDiSetujui && !isSelesai && canBayar && (
        <Card className={canClose ? 'border-emerald-200 dark:border-emerald-500/30' : 'border-slate-200 dark:border-slate-700 opacity-75'}>
          <div className="flex items-center gap-2 mb-2">
            <Lock size={14} className={canClose ? 'text-emerald-500' : 'text-slate-400 dark:text-slate-500'}/>
            <p className="text-sm font-bold text-slate-700 dark:text-slate-200">Tutup & Simpan ke Draft</p>
          </div>
          {!canClose ? (
            <div className="bg-slate-50 dark:bg-slate-800/60 rounded-xl p-3 mb-3 space-y-1">
              {[
                !sub.nota_url      && 'Upload nota pembayaran',
                !sub.tanggal_bayar && 'Catat tanggal pembayaran',
                !sub.jumlah_bayar  && 'Catat jumlah pembayaran',
              ].filter(Boolean).map(m => (
                <p key={m} className="text-xs text-red-500 flex items-center gap-1.5">
                  <span className="w-4 h-4 rounded-full bg-red-100 dark:bg-red-500/10 flex items-center justify-center text-[9px] font-bold flex-shrink-0">✗</span>
                  {m}
                </p>
              ))}
            </div>
          ) : (
            <div className="bg-emerald-50 dark:bg-emerald-500/10 rounded-xl p-2.5 mb-3">
              <p className="text-xs text-emerald-600 dark:text-emerald-400">✅ Semua data lengkap. Siap ditutup.</p>
            </div>
          )}
          <textarea value={closeCat} onChange={e => setCloseCat(e.target.value)} rows={2}
            placeholder="Catatan penutupan (opsional)..."
            className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-500 text-sm outline-none resize-none focus:border-emerald-400 mb-3 disabled:opacity-50"
            disabled={!canClose}/>
          <Button variant="success" className="w-full" onClick={handleClose}
            loading={saving === 'close'} disabled={!canClose}>
            🏁 Tutup & Simpan ke Draft
          </Button>
        </Card>
      )}

      {/* Status Selesai */}
      {isSelesai && (
        <div className="bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-2xl p-4 text-center">
          <p className="text-2xl mb-1">🏁</p>
          <p className="text-sm font-black text-slate-700 dark:text-slate-200">Pengajuan Selesai</p>
          <p className="text-xs text-slate-400 dark:text-slate-500 mt-1">Ditutup {fmtDateTime(sub.ditutup_at)}</p>
          {sub.catatan_tutup && <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">{sub.catatan_tutup}</p>}
          <p className="text-xs font-bold text-emerald-600 dark:text-emerald-400 mt-1.5">💰 {fmtCurrency(sub.jumlah_bayar)}</p>
        </div>
      )}
    </div>
  );
}

/* ══════════════════════════════════════════════════════════════
   MAIN DETAIL PAGE
══════════════════════════════════════════════════════════════ */
export default function DetailPage() {
  const { id }   = useParams();
  const navigate = useNavigate();
  const { user } = useAuthStore();

  const [sub,       setSub]       = useState(null);
  const [revisions, setRevisions] = useState([]);
  const [duplikat, setDuplikat]   = useState([]);   // pengajuan serupa (peringatan utk verifikator)
  // Zona Admin: batalkan / hapus permanen
  const [adminModal, setAdminModal]   = useState('');   // '' | 'cancel' | 'delete'
  const [adminAlasan, setAdminAlasan] = useState('');
  const [adminKonfirmasi, setAdminKonfirmasi] = useState('');
  const [adminBusy, setAdminBusy]     = useState(false);
  const [msgs,      setMsgs]      = useState([]);
  const [loading,   setLoading]   = useState(true);
  const [activeTab, setActiveTab] = useState('asli');
  const [lightbox,  setLightbox]  = useState(null);
  const [msg,       setMsg]       = useState('');

  // Modals
  const [showReject,    setShowReject]    = useState(false);
  const [rejectReason,  setRejectReason]  = useState('');
  const [actLoading,    setActLoading]    = useState('');
  const [reqRevModal,   setReqRevModal]   = useState(false);
  const [reqRevCat,     setReqRevCat]     = useState('');
  const [editSnap,      setEditSnap]      = useState(null); // snapshot yang sedang diedit
  const [exporting,     setExporting]     = useState(false);
  const [reqPayLoading, setReqPayLoading] = useState(false);
  const [reqPelunasanLoading, setReqPelunasanLoading] = useState(false);
  const [reqRevLoading, setReqRevLoading] = useState(false);
  const [revAlasan, setRevAlasan] = useState('');
  const [showRevForm, setShowRevForm] = useState(false);
  const [reqVerifLoading, setReqVerifLoading] = useState(false);
  const [vendorAlasan,  setVendorAlasan]  = useState('');
  const [vendorLoading, setVendorLoading] = useState(0);
  const [ubahVendor,    setUbahVendor]    = useState(false);
  const [konfirmVendor, setKonfirmVendor] = useState(0);   // 0 = tidak ada dialog
  const [tundaModal,   setTundaModal]   = useState(false);
  const [tundaAlasan,  setTundaAlasan]  = useState('');
  const [tundaDurasi,  setTundaDurasi]  = useState(2);
  const [tundaLoading, setTundaLoading] = useState(false);

  const chatRef = useRef(null);
  const fotoRef = useRef(null);
  const activeTabRefChat = useRef(null);
  const [savingFoto, setSavingFoto] = useState(false);

  const doTunda = async () => {
    if (tundaLoading || !tundaAlasan.trim()) return;
    setTundaLoading(true);
    try {
      await submissionAPI.tunda(id, { alasan: tundaAlasan.trim(), durasi: tundaDurasi });
      toast.success('Pengajuan ditunda');
      setTundaModal(false); setTundaAlasan(''); setTundaDurasi(2);
      await load();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Gagal menunda pengajuan');
    }
    setTundaLoading(false);
  };

  const handleRequestVerification = async () => {
    if (reqVerifLoading || sub?.verif_diminta_at) return; // anti double-click sisi klien
    setReqVerifLoading(true);
    try {
      await submissionAPI.requestVerification(id);
      toast.success('Request verifikasi terkirim!');
      await load();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Gagal mengirim request verifikasi');
    }
    setReqVerifLoading(false);
  };

  const handleRequestPayment = async () => {
    if (reqPayLoading || sub?.bayar_diminta_at) return; // anti double-click sisi klien
    setReqPayLoading(true);
    try {
      await submissionAPI.requestPayment(id);
      toast.success('Request pembayaran terkirim!');
      await load();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Gagal mengirim request pembayaran');
    }
    setReqPayLoading(false);
  };

  const handleRequestRevisi = async () => {
    if (reqRevLoading || sub?.usul_revisi_at) return; // anti double-click sisi klien
    if (!revAlasan.trim()) { toast.error('Isi alasan revisi dulu'); return; }
    setReqRevLoading(true);
    try {
      await submissionAPI.requestRevisi(id, revAlasan.trim());
      toast.success('Usulan revisi terkirim!');
      setRevAlasan(''); setShowRevForm(false);
      await load();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Gagal mengirim usulan revisi');
    }
    setReqRevLoading(false);
  };

  const handleRequestPelunasan = async () => {
    if (reqPelunasanLoading || sub?.pelunasan_diminta_at) return;
    setReqPelunasanLoading(true);
    try {
      await submissionAPI.requestPelunasan(id);
      toast.success('Request pelunasan terkirim!');
      await load();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Gagal mengirim request pelunasan');
    }
    setReqPelunasanLoading(false);
  };

  // Duplikat pengajuan → buka form baru dengan data tersalin (kecuali field sesaat)
  const handleDuplikat = () => {
    const pick = (it) => ({
      penjelasan: it.penjelasan, satuan: it.satuan, harga: it.harga,
      diskon: it.diskon, kategori_biaya: it.kategori_biaya,
    });
    const items1 = (sub.items || []).filter(i => (i.vendor_num || 1) !== 2).map(pick);
    navigate('/new', { state: { duplicateFrom: {
      type: sub.type, is_umum: sub.is_umum, kendaraan: sub.kendaraan,
      cabang_manual: sub.cabang_manual,   // bawa cabang/project sumber (jangan default ke cabang user)
      jenis_pembelian: sub.jenis_pembelian,
      vendor: sub.vendor, npwp: sub.npwp, rekening_tujuan: sub.rekening_tujuan,
      alasan: sub.alasan, alasan_type: sub.alasan_type,
      ppn: sub.ppn, pph23: sub.pph23,
      items1,
    } } });
  };

  const load = async () => {
    try {
      const [subRes, revRes] = await Promise.all([
        submissionAPI.getOne(id),
        revisionAPI.list(id),
      ]);
      setSub(subRes.data.data);
      setMsgs(subRes.data.data.messages || []);
      setRevisions(revRes.data.data || []);
      // Peringatan pengajuan ganda — hanya relevan selagi belum diputuskan
      const sd = subRes.data.data;
      if (['Menunggu Verifikasi', 'Terverifikasi'].includes(sd.status)) {
        submissionAPI.checkDuplicate({
          kendaraan: sd.kendaraan, cabang: sd.cabang,
          jenis_pembelian: sd.jenis_pembelian, is_umum: sd.is_umum,
          items: (sd.items || []).map(i => ({ penjelasan: i.penjelasan })),
          exclude_id: sd.id,
        }).then(r => setDuplikat(r.data?.data || [])).catch(() => {});
      } else setDuplikat([]);
    } catch {
      toast.error('Gagal memuat pengajuan');
    } finally {
      setLoading(false);
    }
  };

  // Tambah lampiran ke pengajuan yang sudah tersubmit (foto/PDF)
  const handleUploadFoto = async e => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) { toast.error('Ukuran file maksimal 10MB'); e.target.value = ''; return; }
    setSavingFoto(true);
    try {
      const reader = new FileReader();
      reader.readAsDataURL(file);
      await new Promise(res => { reader.onload = res; });
      await photoAPI.upload(sub.id, {
        fileName: file.name, fileData: reader.result, fileType: file.type,
      });
      await load();
      toast.success('Lampiran berhasil ditambahkan!');
    } catch (err) {
      toast.error(err.response?.data?.error || 'Gagal upload lampiran');
    }
    setSavingFoto(false);
    e.target.value = '';
  };

  useEffect(() => { load(); }, [id]);
  // Selalu tampilkan pesan urut waktu (naik) — tak bergantung urutan dari server
  const sortedMsgs = [...msgs].sort((a, b) => new Date(a.created_at) - new Date(b.created_at));

useEffect(() => {
    const el = chatRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    if (activeTabRefChat.current !== activeTab || nearBottom) el.scrollTop = el.scrollHeight;
    activeTabRefChat.current = activeTab;
  }, [msgs, activeTab]);

  useEffect(() => {
    if (activeTab !== 'chat') return;
    // Buka tab chat → tandai notifikasi chat pengajuan ini terbaca (hapus badge).
    messageAPI.markRead(id).catch(() => {});
    const t = setInterval(async () => {
      try { const { data } = await messageAPI.list(id); setMsgs(prev => ((data.data||[]).length === prev.length ? prev : data.data)); } catch {}
    }, 10000);
    return () => clearInterval(t);
  }, [activeTab, id]);

  // v28: Approval memilih vendor pada pengajuan 2-vendor (total_harga dihitung ulang di server)
  const doSelectVendor = async (n) => {
    if (vendorLoading) return;
    setVendorLoading(n);
    try {
      await submissionAPI.selectVendor(id, n, vendorAlasan.trim());
      toast.success(`Vendor ${n} dipilih`);
      setUbahVendor(false); setVendorAlasan(''); setKonfirmVendor(0);
      await load();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Gagal memilih vendor');
    }
    setVendorLoading(0);
  };

  const doAction = async (action, arg) => {
    setActLoading(action);
    try {
      if (action === 'verify')  await submissionAPI.verify(id);
      if (action === 'approve') await submissionAPI.approve(id);
      if (action === 'reject')  await submissionAPI.reject(id, arg);
      toast.success(
        action === 'approve' ? '✅ Disetujui!' :
        action === 'verify'  ? '✅ Diverifikasi' : '❌ Ditolak'
      );
      await load();
      setShowReject(false);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Terjadi kesalahan');
    }
    setActLoading('');
  };

  const doRequestRevision = async () => {
    if (actLoading === 'req') return;               // cegah klik ganda / double-submit
    if (!reqRevCat.trim()) { toast.error('Alasan revisi wajib diisi'); return; }
    setActLoading('req');
    try {
      await revisionAPI.request(id, { alasan_revisi: reqRevCat });
      toast.success('Permintaan revisi berhasil dikirim');
      setReqRevModal(false);
      setReqRevCat('');
      await load();
      // Pindah ke tab revisi terbaru
      setActiveTab(`revisi-${revisions.length + 1}`);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Gagal meminta revisi');
    }
    setActLoading('');
  };

  const sendMsg = async () => {
    if (!msg.trim()) return;
    try {
      const { data } = await messageAPI.send(id, msg.trim());
      setMsgs(prev => [...prev, data.data]);
      setMsg('');
    } catch { toast.error('Gagal mengirim pesan'); }
  };

  const doAdminAction = async () => {
    if (adminBusy || !adminAlasan.trim()) return;
    setAdminBusy(true);
    try {
      if (adminModal === 'cancel') {
        await submissionAPI.cancel(id, { alasan: adminAlasan });
        toast.success('Pengajuan dibatalkan');
        setAdminModal(''); setAdminAlasan('');
        await load();
      } else {
        await submissionAPI.hardDelete(id, { alasan: adminAlasan, konfirmasi_nomor: adminKonfirmasi });
        toast.success('Pengajuan dihapus permanen');
        navigate('/submissions');
      }
    } catch (err) {
      toast.error(err.response?.data?.error || 'Gagal memproses');
    } finally { setAdminBusy(false); }
  };

  const handleExportPDF = async () => {
    setExporting(true);
    try {
      toast.loading('Membuat PDF...', { id: 'pdf' });
      // Gunakan revisi terakhir yang sudah dikirim (submitted/terverifikasi/disetujui)
      // Items HARUS dari snapshot revisi karena submission_items baru disync saat approve
      const lastRevision = [...revisions].reverse().find(r =>
        ['submitted', 'terverifikasi', 'disetujui'].includes(r.status)
      );
      const exportData = lastRevision ? {
        ...sub,
        alasan:           lastRevision.alasan,
        riwayat:          lastRevision.riwayat,
        vendor:           lastRevision.vendor,
        npwp:             lastRevision.npwp,
        vendor2:          lastRevision.vendor2,
        rekening_tujuan:  lastRevision.rekening_tujuan,
        total_harga:      lastRevision.total_harga,
        ppn:              lastRevision.ppn,
        pph23:            lastRevision.pph23,
        alasan_type:            lastRevision.alasan_type || sub.alasan_type,
        batas_waktu_dana:       lastRevision.batas_waktu_dana || sub.batas_waktu_dana,
        batas_akhir_pembayaran: lastRevision.batas_akhir_pembayaran || sub.batas_akhir_pembayaran,
        items:            lastRevision.items,   // ← items dari snapshot, bukan submission_items
        _isRevision:      true,
        _revisionNumber:  lastRevision.revision_number,
      } : sub;
      await exportSinglePDF(exportData);
      toast.success('PDF berhasil dibuat!', { id: 'pdf' });
    } catch (err) {
      toast.error('Gagal: ' + err.message, { id: 'pdf' });
    }
    setExporting(false);
  };

  if (loading) return <Spinner size={32}/>;
  if (!sub)    return <div className="text-center py-20 text-slate-400 dark:text-slate-500">Pengajuan tidak ditemukan</div>;

  const isAlert      = ['Menunggu Verifikasi', 'Terverifikasi', 'Perlu Revisi'].includes(sub.status) && daysSince(staleAnchor(sub)) > 2;
  // Nota wajib diunggah SETELAH dibayar, jadi hitung sejak tanggal_bayar (bukan approval_at,
  // yang bisa ter-reset oleh revisi). Belum dibayar → belum ada kewajiban nota, badge diam.
  const notaAlert    = sub.status === 'Disetujui' && !!sub.tanggal_bayar && !sub.nota_url && daysSince(sub.tanggal_bayar) >= 1;
  const photos       = sub.photos || [];
  const items1       = (sub.items || []).filter(i => i.vendor_num !== 2);
  const items2       = (sub.items || []).filter(i => i.vendor_num === 2);
  const statusCls    = STATUS_COLOR[sub.status] || 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400';
  const draftRevision = revisions.find(r => r.status === 'draft');

  // Cek apakah user adalah Kepala Operasional (berdasarkan jabatan)
  const isKepalaOp = user.jabatan === 'Kepala Operasional';
  const isPAR      = sub.type === 'PAR';
  // Alur persetujuan efektif cabang (gating tombol); null → fallback aturan lama
  const wfSub      = sub.workflow || null;
  const isHRGADanaSosial = user.jabatan === 'HRGA' && sub.jenis_pembelian === 'Beban Dana Sosial';
  // v28: pengajuan 2-vendor wajib dipilih Approval sebelum disetujui
  // (disamakan dgn izin endpoint select-vendor: Approval & Admin saja)
  const has2Vendor       = !!(sub.vendor2 && items2.length > 0);
  const totalV1          = items1.reduce((s, i) => s + (Number(i.total) || 0), 0);
  const totalV2          = items2.reduce((s, i) => s + (Number(i.total) || 0), 0);
  // v33: total ASLI utk tab Pengajuan Asli = jumlah item asli + Ppn asli.
  // sub.total_harga sengaja TIDAK dipakai di sini karena ditimpa nilai revisi (untuk tracking bayar).
  const totalAsli        = (items1.reduce((s, i) => s + (Number(i.total) || 0), 0)
                          + items2.reduce((s, i) => s + (Number(i.total) || 0), 0)
                          + (Number(sub.ppn) || 0));
  const bolehPilihVendor = ['Approval', 'Admin'].includes(user.role);
  const perluPilihVendor = has2Vendor && !sub.vendor_pilihan && bolehPilihVendor;

  // Permission request revisi — beda untuk PR vs PAR
  const canRequestRevision = isPAR
    ? (isKepalaOp || user.role === 'Admin' || isHRGADanaSosial) && ['Disetujui', 'Menunggu Verifikasi'].includes(sub.status)
    : (['Verifikator', 'Approval', 'Admin'].includes(user.role) || isHRGADanaSosial) &&
      ['Disetujui', 'Terverifikasi', 'Menunggu Verifikasi'].includes(sub.status) &&
      sub.status !== 'Selesai';

  const tabs = [
    { key: 'asli', label: 'Pengajuan Asli' },
    ...revisions.map(r => ({
      key:    `revisi-${r.revision_number}`,
      label:  `Revisi-${r.revision_number}`,
      status: r.status,
    })),
    { key: 'nota', label: 'Nota & Bayar' },
    { key: 'chat', label: `Chat (${msgs.length})` },
  ];

  const activeRevision = revisions.find(r => `revisi-${r.revision_number}` === activeTab);
  // Revisi yang sedang berjalan (butuh aksi verif/approval) — kalau ada,
  // aksi yang benar ada di TAB revisi, bukan di banner global
  const revisiAktif = revisions.find(r => ['submitted', 'terverifikasi'].includes(r.status));

  // v35: total dibayar = DP (uang muka) + pelunasan (dipakai banner request kekurangan/pelunasan)
  const totalDibayar = (Number(sub.jumlah_dp) || 0) + (Number(sub.jumlah_bayar) || 0);

  return (
    <div className="max-w-2xl mx-auto space-y-4">

      {/* ── MODALS ────────────────────────────────────────────── */}
      {lightbox && <Lightbox photo={lightbox} onClose={() => setLightbox(null)}/>}

      {/* RevisiEditor — dari komponen terpisah */}
      {/* Banner status Dibatalkan */}
      {/* Peringatan pengajuan serupa — terlihat oleh verifikator/approval sebelum memutuskan */}
      {duplikat.length > 0 && (
        <div className="rounded-2xl border border-amber-300 dark:border-amber-500/40 bg-amber-50 dark:bg-amber-500/10 p-4">
          <p className="text-xs font-bold text-amber-800 dark:text-amber-300 mb-2">⚠ Mirip dengan pengajuan lain</p>
          <div className="space-y-2">
            {duplikat.map(d => (
              <div key={d.id} className="bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-500/30 rounded-xl px-3 py-2.5 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xs font-bold text-slate-800 dark:text-slate-100 truncate">
                    {d.nomor_pengajuan}
                    <span className="ml-1.5 text-[10px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 px-1.5 py-0.5 rounded-full">{d.status}</span>
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                    {d.item_mirip.join(' · ')} · {fmtCurrency(d.total_harga)} · {fmtDate(d.tanggal)}
                    {d.pemohon ? ` · ${d.pemohon}` : ''}
                  </p>
                </div>
                <Link to={`/submissions/${d.id}`}
                  className="text-[11px] font-bold text-blue-600 dark:text-blue-400 hover:text-blue-700 dark:hover:text-blue-300 whitespace-nowrap flex-shrink-0">
                  Bandingkan →
                </Link>
              </div>
            ))}
          </div>
          <p className="text-[10px] text-amber-700/70 dark:text-amber-300/70 mt-2.5">
            Pastikan bukan pengajuan ganda sebelum memverifikasi/menyetujui.
          </p>
        </div>
      )}

      {sub.status === 'Dibatalkan' && (
        <div className="bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-600 rounded-2xl p-4">
          <p className="text-sm font-bold text-slate-700 dark:text-slate-200">Pengajuan Dibatalkan</p>
          {sub.alasan_batal && <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">Alasan: {sub.alasan_batal}</p>}
        </div>
      )}

      {/* Zona Admin */}
      {user.role === 'Admin' && !['Selesai', 'Dibatalkan'].includes(sub.status) && (
        <div className="bg-white dark:bg-slate-900 border border-red-200 dark:border-red-500/30 rounded-2xl p-4">
          <p className="text-[10px] font-bold text-red-600 dark:text-red-400 uppercase tracking-wide mb-0.5">Zona Admin</p>
          <p className="text-[11px] text-slate-400 dark:text-slate-500 mb-3">Tindakan di bawah ini tercatat permanen di log audit.</p>
          <div className="flex flex-wrap gap-2">
            {!(Number(sub.jumlah_bayar) > 0 || Number(sub.jumlah_dp) > 0) && (
              <button onClick={() => { setAdminModal('cancel'); setAdminAlasan(''); }}
                className="text-xs font-bold text-red-600 dark:text-red-400 border border-red-300 dark:border-red-500/40 rounded-xl px-3.5 py-2 hover:bg-red-50 dark:hover:bg-red-500/10 transition-colors">
                ✕ Batalkan Pengajuan
              </button>
            )}
            <button
              onClick={() => { setAdminModal('delete'); setAdminAlasan(''); setAdminKonfirmasi(''); }}
              disabled={sub.status !== 'Menunggu Verifikasi'}
              title={sub.status !== 'Menunggu Verifikasi' ? 'Hanya untuk pengajuan yang belum diproses' : ''}
              className="text-xs font-bold text-slate-500 dark:text-slate-400 border border-slate-200 dark:border-slate-700 rounded-xl px-3.5 py-2 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors disabled:opacity-40 disabled:cursor-not-allowed">
              🗑 Hapus Permanen{sub.status !== 'Menunggu Verifikasi' ? ' — nonaktif (sudah diproses)' : ''}
            </button>
          </div>
        </div>
      )}

      {/* Modal Zona Admin */}
      {adminModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50" onClick={() => !adminBusy && setAdminModal('')}>
          <div className="bg-white dark:bg-slate-900 rounded-3xl shadow-2xl w-full max-w-md p-5" onClick={e => e.stopPropagation()}>
            <h3 className="text-base font-bold text-red-600 dark:text-red-400 mb-1">
              {adminModal === 'cancel' ? `Batalkan ${sub.nomor_pengajuan}?` : `Hapus permanen ${sub.nomor_pengajuan}?`}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed mb-3">
              {adminModal === 'cancel'
                ? 'Status menjadi "Dibatalkan" — keluar dari semua antrean, tapi dokumen & riwayat tetap tersimpan. Tidak bisa dibuka kembali dari UI.'
                : 'Pengajuan beserta seluruh item, chat, dan notifikasinya DIHAPUS PERMANEN dan tidak bisa dikembalikan.'}
            </p>
            <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1.5">
              Alasan <span className="text-red-500">*wajib</span>
            </label>
            <textarea value={adminAlasan} onChange={e => setAdminAlasan(e.target.value)} rows={2}
              placeholder={adminModal === 'cancel' ? 'Contoh: dobel input — sudah diajukan di 021-PR' : 'Contoh: salah input nomor cabang'}
              className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-500 text-sm text-slate-800 dark:text-slate-100 outline-none focus:border-red-300 focus:ring-2 focus:ring-red-100 dark:focus:ring-red-500/20 resize-none mb-3"/>
            {adminModal === 'delete' && (
              <>
                <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1.5">
                  Ketik ulang nomor pengajuan untuk konfirmasi
                </label>
                <input value={adminKonfirmasi} onChange={e => setAdminKonfirmasi(e.target.value)}
                  placeholder={sub.nomor_pengajuan}
                  className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-500 text-sm text-slate-800 dark:text-slate-100 outline-none focus:border-red-300 focus:ring-2 focus:ring-red-100 dark:focus:ring-red-500/20 mb-3 font-mono"/>
              </>
            )}
            <div className="flex gap-2.5 justify-end">
              <Button variant="secondary" onClick={() => setAdminModal('')} disabled={adminBusy}>Batal</Button>
              <Button variant="danger" onClick={doAdminAction} loading={adminBusy}
                disabled={!adminAlasan.trim() || (adminModal === 'delete' && adminKonfirmasi !== sub.nomor_pengajuan)}>
                {adminModal === 'cancel' ? 'Ya, Batalkan' : 'Ya, Hapus Permanen'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {editSnap && (
        <RevisiEditor
          snapshot={editSnap}
          isUmum={!!sub.is_umum}
          kendaraan={sub.kendaraan}
          onClose={() => setEditSnap(null)}
          onSubmitted={() => { setEditSnap(null); load(); }}
        />
      )}

      {/* Reject pengajuan asli */}
      {showReject && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl p-6 max-w-sm w-full shadow-2xl">
            <h3 className="text-base font-bold text-slate-800 dark:text-slate-100 mb-3">Alasan Penolakan</h3>
            <textarea value={rejectReason} onChange={e => setRejectReason(e.target.value)}
              rows={4} placeholder="Tuliskan alasan penolakan..."
              className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-500 text-sm outline-none resize-none focus:border-red-400 mb-4"/>
            <div className="flex gap-2.5">
              <Button variant="secondary" className="flex-1" onClick={() => setShowReject(false)}>Batal</Button>
              <Button variant="danger" className="flex-1"
                onClick={() => doAction('reject', rejectReason)}
                loading={actLoading === 'reject'}>Tolak</Button>
            </div>
          </div>
        </div>
      )}

      {/* v28: Konfirmasi pemilihan vendor */}
      {konfirmVendor > 0 && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl p-6 max-w-sm w-full shadow-2xl">
            <h3 className="text-base font-bold text-slate-800 dark:text-slate-100 mb-1">Pilih Vendor {konfirmVendor}?</h3>
            <p className="text-sm text-slate-600 dark:text-slate-300 mb-1">
              {konfirmVendor === 2 ? sub.vendor2 : sub.vendor}
            </p>
            <p className="text-sm font-bold text-brand-600 dark:text-brand-400 mb-3">
              Total: {fmtCurrency(konfirmVendor === 2 ? totalV2 : totalV1)}
              {Number(sub.ppn) > 0 ? ` + Ppn ${fmtCurrency(sub.ppn)}` : ''}
            </p>
            <p className="text-xs text-slate-400 dark:text-slate-500 mb-4">
              Nominal pembayaran akan mengikuti vendor ini. Pilihan tercatat di chat dan masih bisa diubah sebelum pembayaran.
            </p>
            {vendorAlasan.trim() && (
              <p className="text-xs text-slate-500 dark:text-slate-400 mb-4">
                <span className="opacity-70">Alasan:</span> {vendorAlasan.trim()}
              </p>
            )}
            <div className="flex gap-2.5">
              <Button variant="secondary" className="flex-1" onClick={() => setKonfirmVendor(0)}>Batal</Button>
              <Button variant="success" className="flex-1" loading={vendorLoading === konfirmVendor}
                onClick={() => doSelectVendor(konfirmVendor)}>Ya, pilih</Button>
            </div>
          </div>
        </div>
      )}

      {/* Modal tunda */}
      {tundaModal && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl p-6 max-w-sm w-full shadow-2xl">
            <h3 className="text-base font-bold text-slate-800 dark:text-slate-100 mb-1">Tunda {sub.nomor_pengajuan}</h3>
            <p className="text-xs text-slate-400 dark:text-slate-500 mb-4">
              Hanya bisa sekali. Pemohon akan diberi tahu beserta alasannya.
            </p>
            <textarea value={tundaAlasan} onChange={e => setTundaAlasan(e.target.value)}
              rows={3} placeholder="Alasan penundaan, mis. menunggu konfirmasi stok vendor..."
              className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-500 text-sm outline-none resize-none focus:border-amber-400 mb-4"/>
            <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-2">Durasi</p>
            <div className="flex gap-2 mb-5">
              {[1, 2, 3, 4].map(d => (
                <button key={d} onClick={() => setTundaDurasi(d)}
                  className={`flex-1 py-2 rounded-xl text-xs font-bold border transition-all ${
                    tundaDurasi === d
                      ? 'bg-amber-500 border-amber-500 text-white'
                      : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 hover:border-amber-300'
                  }`}>{d} hari</button>
              ))}
            </div>
            <div className="flex gap-2.5">
              <Button variant="secondary" className="flex-1"
                onClick={() => { setTundaModal(false); setTundaAlasan(''); }}>Batal</Button>
              <Button className="flex-1 bg-amber-500 hover:bg-amber-600 text-white font-bold"
                onClick={doTunda} loading={tundaLoading} disabled={!tundaAlasan.trim()}>
                Simpan Penundaan
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Modal minta revisi */}
      {reqRevModal && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl p-6 max-w-sm w-full shadow-2xl">
            <h3 className="text-base font-bold text-slate-800 dark:text-slate-100 mb-1">Minta Revisi ke Pemohon</h3>
            <p className="text-xs text-slate-400 dark:text-slate-500 mb-4">
              Pemohon akan mendapat notifikasi dan bisa mengedit pengajuan ini.
            </p>
            <textarea value={reqRevCat} onChange={e => setReqRevCat(e.target.value)}
              rows={4} placeholder="Tuliskan apa yang perlu direvisi secara jelas..."
              className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-500 text-sm outline-none resize-none focus:border-purple-400 mb-4"/>
            <div className="flex gap-2.5">
              <Button variant="secondary" className="flex-1" onClick={() => { setReqRevModal(false); setReqRevCat(''); }}>
                Batal
              </Button>
              <Button className="flex-1 bg-purple-500 hover:bg-purple-600 text-white font-bold"
                onClick={doRequestRevision} loading={actLoading === 'req'} disabled={!reqRevCat.trim()}>
                Kirim Permintaan
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* ── HEADER ────────────────────────────────────────────── */}
      <div className="flex items-start gap-3">
        <button onClick={() => navigate(-1)} className="p-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800/60 flex-shrink-0">
          <ChevronLeft size={18} className="text-slate-600 dark:text-slate-300"/>
        </button>
        <div className="flex-1 min-w-0">
          <p className="text-xs text-slate-400 dark:text-slate-500">Detail Pengajuan</p>
          <h1 className="text-base font-black text-slate-800 dark:text-slate-100 truncate">{sub.nomor_pengajuan}</h1>
          <div className="flex items-center gap-2 mt-1 flex-wrap">
            <span className="text-[10px] font-extrabold px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400">{sub.type}</span>
            {sub.is_umum && <span className="text-[10px] font-extrabold px-2 py-0.5 rounded bg-violet-100 dark:bg-violet-500/10 text-violet-600 dark:text-violet-400">UMUM</span>}
            <span className={`text-[10px] font-bold px-2.5 py-0.5 rounded-full ${statusCls}`}>{sub.status}</span>
            {notaAlert && <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-red-100 dark:bg-red-500/10 text-red-600 dark:text-red-400">⚠ Nota belum diunggah ({daysSince(sub.tanggal_bayar)}h)</span>}
            {sub.revisi_count > 0 && <RevisiBadge count={sub.revisi_count} />}
            {sub.jumlah_dp > 0 && sub.status !== 'Selesai' && <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-500/10 text-amber-700 dark:text-amber-300">DP</span>}
            {isAlert && (
              <span className="text-[10px] font-bold text-orange-500 bg-orange-50 dark:bg-orange-500/10 px-2 py-0.5 rounded-full">
                ⚠ {daysSince(staleAnchor(sub))}h
              </span>
            )}
            {revisions.length > 0 && (
              <span className="text-[10px] font-bold text-purple-500 bg-purple-50 dark:bg-purple-500/10 px-2 py-0.5 rounded-full">
                🔄 {revisions.length}x revisi
              </span>
            )}
          </div>
        </div>
        {/* Duplikat — Operasional/Admin: buat pengajuan baru dari data ini */}
        {['Operasional','Admin'].includes(user.role) && (
        <button onClick={handleDuplikat} title="Duplikat jadi pengajuan baru"
          className="flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800/60 text-slate-600 dark:text-slate-300 text-xs font-bold transition-all flex-shrink-0">
          <Copy size={12}/> Duplikat
        </button>
        )}
        {/* Export PDF */}
        {user.role !== 'Pengawas' && (
        <button onClick={handleExportPDF} disabled={exporting}
          className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-red-500 hover:bg-red-600 disabled:opacity-50 text-white text-xs font-bold transition-all flex-shrink-0">
          {exporting ? <Loader size={12} className="animate-spin"/> : <FileText size={12}/>}
          PDF
        </button>
        )}
      </div>

      {/* ── ACTION BANNERS — berbeda untuk PR vs PAR ─────────── */}

      {/* Verifikasi — aktor sesuai profil alur cabang (sub.workflow) */}
      {(wfSub ? (wfSub.perlu_verifikasi && wfSub.user_verifikasi) : (!isPAR && (user.role === 'Verifikator' || isHRGADanaSosial))) && sub.status === 'Menunggu Verifikasi' && (
        revisiAktif ? (
          <div className="bg-blue-50 dark:bg-blue-500/10 border border-blue-200 dark:border-blue-500/30 rounded-2xl p-4 flex items-center justify-between gap-3">
            <div>
              <p className="text-sm font-bold text-blue-800 dark:text-blue-300">Perlu Verifikasi Anda</p>
              <p className="text-xs text-blue-400 mt-0.5">
                Ada Revisi ke-{revisiAktif.revision_number} — periksa & verifikasi di tab revisinya
              </p>
            </div>
            <Button variant="info" onClick={() => setActiveTab(`revisi-${revisiAktif.revision_number}`)}>
              Lihat Revisi-{revisiAktif.revision_number} →
            </Button>
          </div>
        ) : (
          <div className="bg-blue-50 dark:bg-blue-500/10 border border-blue-200 dark:border-blue-500/30 rounded-2xl p-4 flex items-center justify-between gap-3">
            <div>
              <p className="text-sm font-bold text-blue-800 dark:text-blue-300">Perlu Verifikasi Anda</p>
              <p className="text-xs text-blue-400 mt-0.5">Periksa data pengajuan</p>
            </div>
            <Button variant="info" onClick={() => doAction('verify')} loading={actLoading === 'verify'}>
              Verifikasi
            </Button>
          </div>
        )
      )}

      {/* PR — Approval: setujui/tolak */}
      {/* v28: Pilih vendor — wajib sebelum menyetujui pengajuan 2-vendor */}
      {has2Vendor && bolehPilihVendor && !['Ditolak', 'Dibatalkan'].includes(sub.status) && (
        <div className={`rounded-2xl p-4 border ${sub.vendor_pilihan && !ubahVendor
          ? 'bg-emerald-50 dark:bg-emerald-500/10 border-emerald-200 dark:border-emerald-500/30'
          : 'bg-blue-50 dark:bg-blue-500/10 border-blue-200 dark:border-blue-500/30'}`}>
          {sub.vendor_pilihan && !ubahVendor ? (
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-bold text-emerald-800 dark:text-emerald-300">
                  🏆 Vendor {sub.vendor_pilihan} dipilih — {sub.vendor_pilihan === 2 ? sub.vendor2 : sub.vendor}
                </p>
                <p className="text-xs text-emerald-600 dark:text-emerald-400 mt-0.5">
                  Total dipakai: {fmtCurrency(sub.vendor_pilihan === 2 ? totalV2 : totalV1)}
                  {Number(sub.ppn) > 0 ? ` + Ppn ${fmtCurrency(sub.ppn)}` : ''}
                </p>
                {sub.vendor_pilihan_alasan && (
                  <p className="text-xs text-emerald-700 dark:text-emerald-300/90 mt-1 whitespace-pre-line">
                    <span className="opacity-70">Alasan:</span> {sub.vendor_pilihan_alasan}
                  </p>
                )}
              </div>
              {!['Selesai'].includes(sub.status) && !sub.tanggal_bayar && (
                <button onClick={() => setUbahVendor(true)}
                  className="flex-shrink-0 text-xs font-bold text-emerald-700 dark:text-emerald-300 underline">Ubah pilihan</button>
              )}
            </div>
          ) : (
            <>
              <p className="text-sm font-bold text-blue-800 dark:text-blue-300 mb-1">Pilih Vendor</p>
              <p className="text-xs text-blue-600 dark:text-blue-400 mb-3">
                Pengajuan ini punya 2 vendor. Pilih salah satu — total pembayaran mengikuti pilihan Anda.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 mb-3">
                {[{ n: 1, nama: sub.vendor, tot: totalV1, jml: items1.length },
                  { n: 2, nama: sub.vendor2, tot: totalV2, jml: items2.length }].map(v => (
                  <button key={v.n} onClick={() => setKonfirmVendor(v.n)} disabled={!!vendorLoading}
                    className={`text-left rounded-xl border p-3 transition-all disabled:opacity-50 ${
                      sub.vendor_pilihan === v.n
                        ? 'bg-emerald-50 dark:bg-emerald-500/10 border-emerald-300 dark:border-emerald-500/40'
                        : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 hover:border-blue-400'}`}>
                    <p className="text-[10px] font-bold text-slate-400 dark:text-slate-500">VENDOR {v.n}</p>
                    <p className="text-sm font-bold text-slate-800 dark:text-slate-100 truncate">{v.nama || '—'}</p>
                    <p className="text-sm font-bold text-brand-600 dark:text-brand-400 mt-1">{fmtCurrency(v.tot)}</p>
                    <p className="text-[10px] text-slate-400 dark:text-slate-500">{v.jml} item</p>
                  </button>
                ))}
              </div>
              <input type="text" value={vendorAlasan} onChange={e => setVendorAlasan(e.target.value)}
                placeholder="Alasan pemilihan (opsional)"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-500 text-xs outline-none focus:border-blue-400"/>
              {ubahVendor && (
                <button onClick={() => { setUbahVendor(false); setVendorAlasan(''); }}
                  className="mt-2 text-xs text-slate-500 dark:text-slate-400 underline">Batal ubah</button>
              )}
            </>
          )}
        </div>
      )}

      {(wfSub ? (wfSub.perlu_verifikasi && wfSub.user_setujui) : (!isPAR && (user.role === 'Approval' || isHRGADanaSosial))) && sub.status === 'Terverifikasi' && (
        revisiAktif ? (
          <div className="bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 rounded-2xl p-4 flex items-center justify-between gap-3">
            <div>
              <p className="text-sm font-bold text-amber-800 dark:text-amber-300">Menunggu Keputusan Anda</p>
              <p className="text-xs text-amber-500 mt-0.5">
                Ada Revisi ke-{revisiAktif.revision_number} — putuskan di tab revisinya
              </p>
            </div>
            <Button variant="primary" onClick={() => setActiveTab(`revisi-${revisiAktif.revision_number}`)}>
              Lihat Revisi-{revisiAktif.revision_number} →
            </Button>
          </div>
        ) : (
          <div className="bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 rounded-2xl p-4">
            <p className="text-sm font-bold text-amber-800 dark:text-amber-300 mb-3">Menunggu Keputusan Anda</p>
            <div className="flex gap-2.5">
              <Button variant="danger"  className="flex-1" onClick={() => setShowReject(true)}>✗ Tolak</Button>
              <Button variant="success" className="flex-1" onClick={() => doAction('approve')}
                disabled={perluPilihVendor}
                loading={actLoading === 'approve'}>✓ Setujui</Button>
            </div>
            {perluPilihVendor && (
              <p className="text-xs text-red-600 dark:text-red-400 mt-2">Pilih vendor terlebih dahulu sebelum menyetujui.</p>
            )}
          </div>
        )
      )}

      {/* Alur tanpa verifikasi terpisah — approver langsung setujui/tolak dari Menunggu Verifikasi */}
      {(wfSub ? (!wfSub.perlu_verifikasi && wfSub.user_setujui) : (isPAR && (isKepalaOp || isHRGADanaSosial))) && ['Menunggu Verifikasi', 'Terverifikasi'].includes(sub.status) && (
        revisiAktif ? (
          <div className="bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/30 rounded-2xl p-4 flex items-center justify-between gap-3">
            <div>
              <p className="text-sm font-bold text-emerald-800 dark:text-emerald-300">Menunggu Keputusan Anda</p>
              <p className="text-xs text-emerald-600 dark:text-emerald-400 mt-0.5">
                Ada Revisi ke-{revisiAktif.revision_number} — periksa & putuskan di tab revisinya
              </p>
            </div>
            <Button variant="success" onClick={() => setActiveTab(`revisi-${revisiAktif.revision_number}`)}>
              Lihat Revisi-{revisiAktif.revision_number} →
            </Button>
          </div>
        ) : sub.status === 'Menunggu Verifikasi' ? (
          <div className="bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/30 rounded-2xl p-4">
            <p className="text-sm font-bold text-emerald-800 dark:text-emerald-300 mb-1">Menunggu Keputusan Anda</p>
            <p className="text-xs text-emerald-600 dark:text-emerald-400 mb-3">Anda dapat langsung menyetujui atau menolak pengajuan ini tanpa verifikasi terpisah.</p>
            <div className="flex gap-2.5">
              <Button variant="danger"  className="flex-1" onClick={() => setShowReject(true)}>✗ Tolak</Button>
              <Button variant="success" className="flex-1" onClick={() => doAction('approve')}
                loading={actLoading === 'approve'}>✓ Setujui</Button>
            </div>
          </div>
        ) : null
      )}

      {/* PAR — info untuk Verifikator/Approval (mereka hanya bisa LIHAT) */}
      {isPAR && !isKepalaOp && user.role !== 'Admin' && user.role !== 'Operasional' &&
       ['Menunggu Verifikasi', 'Perlu Revisi'].includes(sub.status) && (
        <div className="bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-2xl p-3 flex items-center gap-2">
          <span className="text-base">👁</span>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Pengajuan PAR ini menunggu persetujuan <strong>Kepala Operasional</strong>.
            Anda dapat melihat detailnya tetapi tidak perlu melakukan verifikasi/approval.
          </p>
        </div>
      )}

      {/* Pemohon: perlu revisi */}
      {sub.status === 'Perlu Revisi' && user.role === 'Operasional' && draftRevision && (
        <div className="bg-purple-50 dark:bg-purple-500/10 border border-purple-200 dark:border-purple-500/30 rounded-2xl p-4 flex items-center justify-between gap-3">
          <div>
            <p className="text-sm font-bold text-purple-800 dark:text-purple-300">
              📝 Perlu Revisi ke-{draftRevision.revision_number}
            </p>
            <p className="text-xs text-purple-500 mt-0.5">{draftRevision.alasan_revisi}</p>
          </div>
          <button
            onClick={() => navigate(`/submissions/${sub.id}/revisi/${draftRevision.id}`)}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-purple-500 hover:bg-purple-600 text-white text-xs font-bold transition-all flex-shrink-0">
            <RefreshCw size={12}/> Edit Revisi
          </button>
        </div>
      )}

      {/* Tombol minta revisi (Verifikator/Approval) */}
      {canRequestRevision && (
        <button onClick={() => setReqRevModal(true)}
          className="w-full flex items-center justify-center gap-2 py-2.5 rounded-2xl border-2 border-dashed border-purple-300 dark:border-purple-500/40 hover:border-purple-500 text-purple-600 dark:text-purple-400 text-sm font-semibold transition-colors">
          <RefreshCw size={14}/> Minta Revisi ke Pemohon
        </button>
      )}

      {/* Tunda — badge bila sudah ditunda, tombol bila belum & >3 hari */}
      {['Menunggu Verifikasi', 'Terverifikasi'].includes(sub.status) && (
        sub.ditunda_sampai ? (
          <div className="rounded-2xl bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 p-3">
            <div className="flex items-center gap-2 mb-1.5">
              <PauseCircle size={16} className="text-amber-600 dark:text-amber-400 flex-shrink-0"/>
              <span className="text-sm font-bold text-amber-700 dark:text-amber-300">
                {sub.ditunda_sampai < new Date().toISOString().slice(0, 10)
                  ? `Masa tunda habis (${fmtDate(sub.ditunda_sampai)})`
                  : `Ditunda s/d ${fmtDate(sub.ditunda_sampai)}`}
              </span>
            </div>
            {sub.alasan_tunda && (
              <p className="text-xs text-amber-700 dark:text-amber-300/90 leading-relaxed whitespace-pre-line">
                <span className="opacity-70">Alasan:</span> {sub.alasan_tunda}
                {sub.ditunda_at && <span className="opacity-70"> · {fmtDate(sub.ditunda_at)}</span>}
              </p>
            )}
          </div>
        ) : ['Verifikator', 'Approval', 'Admin'].includes(user.role) &&
            (Date.now() - new Date(staleAnchor(sub)).getTime()) >= 3 * 86400000 && (
          <div className="rounded-2xl bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 p-3 flex items-center gap-3">
            <PauseCircle size={20} className="text-amber-600 dark:text-amber-400 flex-shrink-0"/>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-bold text-amber-700 dark:text-amber-300">Menggantung {daysSince(staleAnchor(sub))} hari</p>
              <p className="text-xs text-amber-600 dark:text-amber-400/80">Proses, atau tunda bila menunggu pihak lain</p>
            </div>
            <button onClick={() => setTundaModal(true)}
              className="flex-shrink-0 flex items-center gap-1.5 px-3 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold transition-colors">
              <PauseCircle size={13}/> Tunda
            </button>
          </div>
        )
      )}

      {/* Request Verifikasi — hanya pemohon, ≥2 hari masih Menunggu Verifikasi */}
      {user.id === sub.pemohon_id && sub.status === 'Menunggu Verifikasi' &&
       (Date.now() - new Date(sub.tanggal).getTime()) >= 2 * 86400000 && (
        sub.verif_diminta_at ? (
          <div className="w-full flex items-center justify-center gap-2 py-2.5 rounded-2xl bg-blue-50 dark:bg-blue-500/10 border border-blue-200 dark:border-blue-500/30 text-blue-700 dark:text-blue-300 text-sm font-semibold">
            ✓ Verifikasi sudah diminta · {fmtDate(sub.verif_diminta_at)}
          </div>
        ) : (
          <button onClick={handleRequestVerification} disabled={reqVerifLoading}
            className="w-full flex items-center justify-center gap-2 py-2.5 rounded-2xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-bold transition-colors">
            {reqVerifLoading ? <Loader size={14} className="animate-spin"/> : <Send size={14}/>} Request Verifikasi
          </button>
        )
      )}

      {/* Request Pembayaran — hanya pemohon, setelah Disetujui, sebelum dibayar */}
      {user.id === sub.pemohon_id && sub.status === 'Disetujui' && !sub.tanggal_bayar && (
        sub.bayar_diminta_at ? (
          <div className="w-full flex items-center justify-center gap-2 py-2.5 rounded-2xl bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-sm font-semibold">
            ✓ Pembayaran sudah direquest · {fmtDate(sub.bayar_diminta_at)}
          </div>
        ) : sub.nota_tertunggak ? (
          <div className="w-full py-2.5 px-3 rounded-2xl bg-red-50 dark:bg-red-500/10 border border-red-200 dark:border-red-500/30 text-red-600 dark:text-red-400 text-sm font-semibold text-center">
            🔒 Request pembayaran terkunci — unggah dulu nota{' '}
            <Link to={`/submissions/${sub.nota_tertunggak.id}`} className="underline font-bold">{sub.nota_tertunggak.nomor}</Link>
          </div>
        ) : (
          <button onClick={handleRequestPayment} disabled={reqPayLoading}
            className="w-full flex items-center justify-center gap-2 py-2.5 rounded-2xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-sm font-bold transition-colors">
            {reqPayLoading ? <Loader size={14} className="animate-spin"/> : <Send size={14}/>} Request Pembayaran
          </button>
        )
      )}

      {/* v33: Request Kekurangan — pemohon, saat sudah dibayar tapi total naik (revisi) */}
      {user.id === sub.pemohon_id && sub.status === 'Disetujui' && sub.tanggal_bayar &&
       (Number(sub.jumlah_bayar) || 0) > 0 &&
       totalDibayar < (Number(sub.total_harga) || 0) && (
        sub.bayar_diminta_at ? (
          <div className="w-full flex items-center justify-center gap-2 py-2.5 rounded-2xl bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 text-amber-700 dark:text-amber-300 text-sm font-semibold">
            ✓ Kekurangan sudah direquest · {fmtDate(sub.bayar_diminta_at)}
          </div>
        ) : (
          <div className="w-full rounded-2xl bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 p-3">
            <p className="text-sm font-bold text-amber-700 dark:text-amber-300 mb-0.5">
              Kurang bayar: {fmtCurrency(Math.max(0, (Number(sub.total_harga)||0) - totalDibayar))}
            </p>
            <p className="text-[11px] text-amber-600 dark:text-amber-400 mb-2.5">
              Total pengajuan naik jadi {fmtCurrency(sub.total_harga)} (revisi), sudah dibayar {fmtCurrency(totalDibayar)}.
            </p>
            <button onClick={handleRequestPayment} disabled={reqPayLoading}
              className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 disabled:opacity-50 text-white text-sm font-bold transition-colors">
              {reqPayLoading ? <Loader size={14} className="animate-spin"/> : <Send size={14}/>} Request Kekurangan
            </button>
          </div>
        )
      )}

      {/* Request Pelunasan — pemohon, setelah DP dibayar & masih ada sisa */}
      {user.id === sub.pemohon_id && sub.status === 'Disetujui' &&
       (Number(sub.jumlah_dp) || 0) > 0 &&
       ((Number(sub.total_harga) || 0) - ((Number(sub.jumlah_dp) || 0) + (Number(sub.jumlah_bayar) || 0))) > 0 && (
        sub.pelunasan_diminta_at ? (
          <div className="w-full flex items-center justify-center gap-2 py-2.5 rounded-2xl bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-sm font-semibold">
            ✓ Pelunasan sudah direquest · {fmtDate(sub.pelunasan_diminta_at)}
          </div>
        ) : (
          <div className="w-full rounded-2xl bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/30 p-3">
            <p className="text-sm font-bold text-emerald-700 dark:text-emerald-300 mb-0.5">
              Sisa pelunasan: {fmtCurrency(Math.max(0, (Number(sub.total_harga)||0) - ((Number(sub.jumlah_dp)||0) + (Number(sub.jumlah_bayar)||0))))}
            </p>
            <p className="text-[11px] text-emerald-600 dark:text-emerald-400 mb-2.5">
              DP {fmtCurrency(sub.jumlah_dp)} dari total {fmtCurrency(sub.total_harga)}{(Number(sub.jumlah_bayar)||0) > 0 ? ` · dibayar ${fmtCurrency(sub.jumlah_bayar)}` : ''}.
            </p>
            <button onClick={handleRequestPelunasan} disabled={reqPelunasanLoading}
              className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-sm font-bold transition-colors">
              {reqPelunasanLoading ? <Loader size={14} className="animate-spin"/> : <Send size={14}/>} Request Pelunasan
            </button>
          </div>
        )
      )}

      {/* Request Revisi — pemohon mengusulkan revisi + alasan (status masih aktif) */}
      {user.id === sub.pemohon_id &&
       ['Menunggu Verifikasi', 'Terverifikasi', 'Disetujui'].includes(sub.status) && (
        sub.usul_revisi_at ? (
          <div className="w-full py-2.5 px-3 rounded-2xl bg-purple-50 dark:bg-purple-500/10 border border-purple-200 dark:border-purple-500/30 text-purple-700 dark:text-purple-300 text-sm font-semibold text-center">
            ✓ Revisi sudah diusulkan · {fmtDate(sub.usul_revisi_at)}
            {sub.usul_revisi_alasan && <p className="text-[11px] font-normal mt-0.5">{sub.usul_revisi_alasan}</p>}
          </div>
        ) : showRevForm ? (
          <div className="w-full rounded-2xl bg-purple-50 dark:bg-purple-500/10 border border-purple-200 dark:border-purple-500/30 p-3">
            <p className="text-sm font-bold text-purple-700 dark:text-purple-300 mb-2">Ajukan Revisi</p>
            <textarea value={revAlasan} onChange={e => setRevAlasan(e.target.value)} rows={2}
              placeholder="Alasan perlu revisi (mis. salah harga item, ganti vendor)..."
              className="w-full px-3 py-2.5 rounded-xl border border-purple-200 dark:border-purple-500/30 dark:bg-slate-900 dark:text-slate-100 text-sm outline-none resize-none focus:border-purple-400 mb-2.5"/>
            <div className="flex gap-2">
              <button onClick={() => { setShowRevForm(false); setRevAlasan(''); }}
                className="flex-1 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 text-sm font-bold">
                Batal
              </button>
              <button onClick={handleRequestRevisi} disabled={reqRevLoading || !revAlasan.trim()}
                className="flex-1 flex items-center justify-center gap-2 py-2.5 rounded-xl bg-purple-600 hover:bg-purple-700 disabled:opacity-50 text-white text-sm font-bold transition-colors">
                {reqRevLoading ? <Loader size={14} className="animate-spin"/> : <Send size={14}/>} Kirim Usulan
              </button>
            </div>
          </div>
        ) : (
          <button onClick={() => setShowRevForm(true)}
            className="w-full flex items-center justify-center gap-2 py-2.5 rounded-2xl border-2 border-dashed border-purple-300 dark:border-purple-500/40 hover:border-purple-500 text-purple-600 dark:text-purple-400 text-sm font-bold transition-colors">
            <Send size={14}/> Request Revisi
          </button>
        )
      )}

      {/* ── TABS ──────────────────────────────────────────────── */}
      <div className="overflow-x-auto scrollbar-hide">
        <div className="flex gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-2xl w-max min-w-full">
          {tabs.map(t => (
            <button key={t.key} onClick={() => setActiveTab(t.key)}
              className={`flex-shrink-0 px-3 py-2 rounded-xl text-xs font-semibold transition-all whitespace-nowrap flex items-center gap-1.5 ${
                activeTab === t.key ? 'bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 shadow-sm' : 'text-slate-400 dark:text-slate-500 hover:text-slate-600 dark:hover:text-slate-300'
              }`}>
              {t.label}
              {t.status && (
                <span className={`w-2 h-2 rounded-full ${
                  t.status === 'disetujui'                                        ? 'bg-emerald-500' :
                  t.status === 'submitted' || t.status === 'terverifikasi'        ? 'bg-amber-400'   :
                  t.status === 'ditolak'                                          ? 'bg-red-500'     :
                  'bg-slate-300 dark:bg-slate-600'
                }`}/>
              )}
            </button>
          ))}
        </div>
      </div>

      {/* ── TAB: PENGAJUAN ASLI ───────────────────────────────── */}
      {activeTab === 'asli' && (
        <div className="space-y-4">
          {/* Timeline */}
          <Card>
            <p className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest mb-3">Status Alur</p>
            {[
              { label: 'Dibuat',              info: `${sub.pemohon?.name} · ${fmtDateTime(sub.tanggal)}`,                     done: true },
              { label: 'Menunggu Verifikasi', info: sub.verifikasi_at ? `Diterima ${fmtDate(sub.verifikasi_at)}` : 'Menunggu...', done: !!sub.verifikasi_at },
              { label: 'Diverifikasi',        info: sub.verifikator_id ? [sub.verifikator?.name, sub.verifikasi_at && fmtDate(sub.verifikasi_at)].filter(Boolean).join(' · ') : '—', done: !!sub.verifikator_id },
              ...(revisions.length > 0 ? [{ label: `${revisions.length}x Revisi`, info: sub.revisi_selesai_at ? `Selesai ${fmtDate(sub.revisi_selesai_at)}` : 'Ada revisi', done: !!sub.revisi_selesai_at, isRevisi: true }] : []),
              { label: 'Keputusan Pengajuan',  info: sub.approval_at ? `${sub.status} · ${fmtDate(sub.approval_at)}` : 'Menunggu...', done: !!sub.approval_at, isReject: sub.status === 'Ditolak' },
              ...(['Disetujui', 'Selesai'].includes(sub.status) ? [
                { label: 'Pembayaran', info: sub.tanggal_bayar ? `${fmtCurrency(sub.jumlah_bayar)} · ${fmtDate(sub.tanggal_bayar)}` : 'Belum dicatat', done: !!sub.tanggal_bayar },
                { label: 'Selesai',    info: sub.ditutup_at ? `Ditutup ${fmtDate(sub.ditutup_at)}` : 'Menunggu...', done: sub.status === 'Selesai' },
              ] : []),
            ].map((t, i, arr) => (
              <div key={i} className="flex gap-3">
                <div className="flex flex-col items-center w-5">
                  <div className={`w-5 h-5 rounded-full flex items-center justify-center ${
                    t.done ? t.isReject ? 'bg-red-500' : t.isRevisi ? 'bg-purple-500' : 'bg-emerald-500' : 'bg-slate-200 dark:bg-slate-700'
                  }`}>
                    {t.done && <Check size={10} className="text-white"/>}
                  </div>
                  {i < arr.length - 1 && (
                    <div className={`w-0.5 flex-1 min-h-[14px] mt-1 mb-1 ${t.done ? 'bg-emerald-200 dark:bg-emerald-500/20' : 'bg-slate-200 dark:bg-slate-700'}`}/>
                  )}
                </div>
                <div className={`pb-3 ${i === arr.length - 1 ? 'pb-0' : ''}`}>
                  <p className={`text-sm font-semibold ${t.done ? 'text-slate-800 dark:text-slate-100' : 'text-slate-400 dark:text-slate-500'}`}>{t.label}</p>
                  <p className="text-xs text-slate-400 dark:text-slate-500 mt-0.5">{t.info}</p>
                </div>
              </div>
            ))}
          </Card>

          {/* Info Pengajuan */}
          <Card padding={false}>
            <p className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest px-4 pt-3 pb-2">Informasi Pengajuan</p>
            {[
              ['Pemohon',          sub.pemohon?.name],
              ['Cabang',           sub.cabang_manual || sub.cabang],
              ...(sub.is_umum ? [] : [['Kendaraan', sub.kendaraan]]),
              ['Jenis Pembelian',  sub.jenis_pembelian],
              // Bila 2 vendor, info vendor pindah ke kartu "Vendor" terpisah di bawah
              ...(has2Vendor ? [] : [
                ['Vendor',         sub.vendor],
                ...(sub.npwp            ? [['NPWP/KTP',  sub.npwp]]            : []),
                ...(sub.rekening_tujuan ? [['Rekening',  sub.rekening_tujuan]] : []),
              ]),
              ['Tgl Pengajuan',    fmtDate(sub.tanggal)],
              ['Batas Waktu Dana', /^\d+$/.test(String(sub.batas_waktu_dana||'').trim()) ? `${sub.batas_waktu_dana} Hari` : sub.batas_waktu_dana],
              ['Batas Akhir Bayar',sub.batas_akhir_pembayaran ? fmtDate(sub.batas_akhir_pembayaran) : '—'],
              ['Total',            fmtCurrency(sub.total_harga)],
              ...(sub.jumlah_bayar > 0 ? [['Dibayar', fmtCurrency(sub.jumlah_bayar)]] : []),
            ].map(([k, v], i, arr) => (
              <div key={k} className={`flex justify-between gap-4 px-4 py-2.5 ${i < arr.length - 1 ? 'border-b border-slate-50 dark:border-slate-800' : ''}`}>
                <span className="text-xs text-slate-400 dark:text-slate-500 flex-shrink-0">{k}</span>
                <span className="text-xs font-semibold text-slate-700 dark:text-slate-200 text-right whitespace-pre-line">{v || '—'}</span>
              </div>
            ))}
          </Card>

          {/* v29: 2 vendor → dua kolom (vendor + item + riwayat); 1 vendor → tampilan biasa */}
          {has2Vendor ? (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 items-start">
              {[
                { v: 1, nama: sub.vendor,  npwp: sub.npwp,  rek: sub.rekening_tujuan,  tot: totalV1, its: items1, riw: sub.riwayat },
                { v: 2, nama: sub.vendor2, npwp: sub.npwp2, rek: sub.rekening_tujuan2, tot: totalV2, its: items2, riw: sub.riwayat2 },
              ].map(d => {
                const dipilih = sub.vendor_pilihan === d.v;
                const redup   = !!sub.vendor_pilihan && !dipilih;
                return (
                  <Card key={d.v} padding={false} className={`${redup ? 'opacity-50' : ''} ${dipilih ? 'ring-1 ring-emerald-300 dark:ring-emerald-500/40' : ''} transition-opacity`}>
                    {/* Kepala vendor */}
                    <div className={`px-4 py-3 border-b border-slate-50 dark:border-slate-800 ${dipilih ? 'bg-emerald-50 dark:bg-emerald-500/10' : ''}`}>
                      <div className="flex items-center gap-2 mb-1.5">
                        <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded-full flex-shrink-0 ${
                          d.v === 1 ? 'bg-blue-100 dark:bg-blue-500/10 text-blue-600 dark:text-blue-400' : 'bg-orange-100 dark:bg-orange-500/10 text-orange-600 dark:text-orange-400'
                        }`}>V{d.v}</span>
                        <p className="text-sm font-bold text-slate-800 dark:text-slate-100 truncate flex-1 min-w-0">{d.nama || '—'}</p>
                        {dipilih && (
                          <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-emerald-500 text-white flex-shrink-0">DIPILIH</span>
                        )}
                      </div>
                      <div className="space-y-0.5">
                        <div className="flex justify-between gap-3">
                          <span className="text-[11px] text-slate-400 dark:text-slate-500 flex-shrink-0">NPWP/KTP</span>
                          <span className="text-[11px] text-slate-600 dark:text-slate-300 text-right">{d.npwp || '—'}</span>
                        </div>
                        <div className="flex justify-between gap-3">
                          <span className="text-[11px] text-slate-400 dark:text-slate-500 flex-shrink-0">Rekening</span>
                          <span className="text-[11px] text-slate-600 dark:text-slate-300 text-right whitespace-pre-line">{d.rek || '—'}</span>
                        </div>
                      </div>
                    </div>

                    {/* Rincian item vendor ini */}
                    <p className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest px-4 pt-3 pb-1.5">Rincian Item</p>
                    {d.its.length === 0 && <p className="px-4 pb-3 text-xs text-slate-400 dark:text-slate-500">—</p>}
                    {d.its.map((item, i) => (
                      <div key={item.id || i} className="px-4 py-2 border-b border-slate-50 dark:border-slate-800">
                        <p className="text-[13px] text-slate-700 dark:text-slate-200 leading-snug mb-0.5">{item.penjelasan}</p>
                        <div className="flex justify-between">
                          <span className="text-[11px] text-slate-400 dark:text-slate-500">{Number(item.harga) > 0 ? `${item.satuan} × ${fmtCurrency(item.harga)}` : item.satuan}</span>
                          <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">{fmtCurrency(item.total || item.harga)}</span>
                        </div>
                      </div>
                    ))}
                    <div className={`flex justify-between px-4 py-2.5 border-b border-slate-50 dark:border-slate-800 ${dipilih ? 'bg-emerald-50/60 dark:bg-emerald-500/5' : ''}`}>
                      <span className="text-xs font-bold text-slate-600 dark:text-slate-300">Total</span>
                      <span className={`text-sm font-bold ${dipilih ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-700 dark:text-slate-200'}`}>{fmtCurrency(d.tot)}</span>
                    </div>

                    {/* Riwayat vendor ini */}
                    <p className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest px-4 pt-3 pb-1.5">Riwayat</p>
                    <p className="px-4 pb-3 text-xs text-slate-600 dark:text-slate-300 leading-relaxed whitespace-pre-line">{(d.riw || '').trim() || '—'}</p>
                  </Card>
                );
              })}
            </div>
          ) : (
          <Card padding={false}>
            <p className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest px-4 pt-3 pb-2">Rincian Item</p>
            {[
              ...items1.map(i => ({ ...i, _v: 1 })),
              ...items2.map(i => ({ ...i, _v: 2 })),
            ].map((item, i, arr) => (
              <div key={item.id || i} className={`px-4 py-3 ${i < arr.length - 1 ? 'border-b border-slate-50 dark:border-slate-800' : ''}`}>
                <div className="flex items-start gap-2 mb-1">
                  {items2.length > 0 && (
                    <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded-full flex-shrink-0 mt-0.5 ${
                      item._v === 1 ? 'bg-blue-100 dark:bg-blue-500/10 text-blue-600 dark:text-blue-400' : 'bg-orange-100 dark:bg-orange-500/10 text-orange-600 dark:text-orange-400'
                    }`}>V{item._v}</span>
                  )}
                  <p className="text-sm font-medium text-slate-700 dark:text-slate-200 leading-relaxed">{item.penjelasan}</p>
                </div>
                {Number(item.diskon) > 0 ? (
                  <>
                    <div className="flex justify-between text-xs text-slate-500 dark:text-slate-400 mb-0.5">
                      <span>{item.satuan} × {fmtCurrency(item.harga)}</span>
                      <span>{fmtCurrency((Number(item.total)||0) + (Number(item.diskon)||0))}</span>
                    </div>
                    <div className="flex justify-between text-[11px] text-rose-500 mb-0.5">
                      <span>Diskon</span>
                      <span>− {fmtCurrency(item.diskon)}</span>
                    </div>
                    <div className="flex justify-between border-t border-slate-50 dark:border-slate-800 pt-1">
                      <span className="text-xs text-slate-500 dark:text-slate-400">Subtotal</span>
                      <span className="text-xs font-bold text-slate-600 dark:text-slate-300">{fmtCurrency(item.total || item.harga)}</span>
                    </div>
                  </>
                ) : (
                  <div className="flex justify-between">
                    <span className="text-xs text-slate-400 dark:text-slate-500">{Number(item.harga) > 0 ? `${item.satuan} × ${fmtCurrency(item.harga)}` : item.satuan}</span>
                    <span className="text-xs font-bold text-slate-600 dark:text-slate-300">{fmtCurrency(item.total || item.harga)}</span>
                  </div>
                )}
              </div>
            ))}
            {Number(sub.ppn) > 0 && (
              <div className="flex justify-between px-4 py-2 border-t border-slate-50 dark:border-slate-800">
                <span className="text-xs text-slate-500 dark:text-slate-400">Ppn</span>
                <span className="text-xs font-bold text-emerald-600 dark:text-emerald-400">+ {fmtCurrency(sub.ppn)}</span>
              </div>
            )}
            <div className="flex justify-between px-4 py-3 bg-amber-50 dark:bg-amber-500/10 border-t border-amber-100 dark:border-amber-500/20">
              <span className="text-sm font-extrabold text-amber-800 dark:text-amber-300">TOTAL</span>
              <span className="text-base font-black text-amber-500">{fmtCurrency(totalAsli)}</span>
            </div>
          </Card>

          )}

          {/* Keterangan */}
          <Card>
            <p className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest mb-3">Keterangan</p>
            <div className="space-y-3">
              {sub.alasan_type?.trim() && (
                <div>
                  <p className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase mb-1">Type</p>
                  <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">{sub.alasan_type}</p>
                </div>
              )}
              <div>
                <p className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase mb-1">Alasan</p>
                <p className="text-sm text-slate-700 dark:text-slate-200 leading-relaxed whitespace-pre-line">{sub.alasan || '—'}</p>
              </div>
              {sub.pph23?.trim() && (
                <div>
                  <p className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase mb-1">Pph23</p>
                  <p className="text-sm text-slate-700 dark:text-slate-200 leading-relaxed whitespace-pre-line">{sub.pph23}</p>
                </div>
              )}
              {!has2Vendor && (
                <div>
                  <p className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase mb-1">Riwayat</p>
                  <p className="text-sm text-slate-700 dark:text-slate-200 leading-relaxed whitespace-pre-line">{sub.riwayat || '—'}</p>
                </div>
              )}
              {sub.alasan_tolak && (
                <div className="bg-red-50 dark:bg-red-500/10 border border-red-100 dark:border-red-500/20 rounded-xl p-3">
                  <p className="text-[10px] font-bold text-red-500 uppercase mb-1">Alasan Penolakan</p>
                  <p className="text-sm text-red-700 dark:text-red-300">{sub.alasan_tolak}</p>
                </div>
              )}
            </div>
          </Card>

          {/* Foto */}
          <Card padding={false}>
            <div className="flex items-center justify-between px-4 pt-3 pb-2">
              <p className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest">
                Foto Lampiran ({photos.length})
              </p>
              {(user && (sub.pemohon_id === user.id || ['Admin', 'Verifikator', 'Approval'].includes(user.role))) && (
                <>
                  <input ref={fotoRef} type="file" accept="image/*,.pdf" className="hidden" onChange={handleUploadFoto}/>
                  <button onClick={() => fotoRef.current?.click()} disabled={savingFoto}
                    className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-600 disabled:opacity-50 text-white text-[10px] font-bold">
                    <Upload size={10}/> {savingFoto ? 'Mengunggah…' : 'Tambah'}
                  </button>
                </>
              )}
            </div>
            {photos.length === 0 ? (
              <p className="px-4 pb-4 text-xs text-slate-400 dark:text-slate-500">Belum ada lampiran. Klik "Tambah" untuk mengunggah foto atau PDF.</p>
            ) : (
              <div className="p-3 grid grid-cols-2 gap-3">
                {photos.map(p => {
                  const isImg = p.file_url?.match(/\.(jpg|jpeg|png|webp)/i);
                  return (
                    <div key={p.id} className="rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700">
                      <div className="relative aspect-square bg-slate-100 dark:bg-slate-800 cursor-pointer group" onClick={() => setLightbox(p)}>
                        {isImg
                          ? <img src={p.file_url} alt={p.file_name} className="w-full h-full object-cover"/>
                          : <div className="w-full h-full flex items-center justify-center"><p className="text-3xl">📄</p></div>
                        }
                        <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 flex items-center justify-center">
                          <ZoomIn size={20} className="text-white"/>
                        </div>
                      </div>
                      <div className="p-2">
                        <p className="text-[10px] text-slate-600 dark:text-slate-300 truncate mb-1.5">{p.file_name}</p>
                        <div className="flex gap-1.5">
                          <button onClick={() => setLightbox(p)}
                            className="flex-1 flex items-center justify-center gap-1 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[10px] font-semibold">
                            <Eye size={10}/> Lihat
                          </button>
                          <a href={p.file_url} download={p.file_name} target="_blank" rel="noreferrer"
                            className="flex-1 flex items-center justify-center gap-1 py-1.5 rounded-lg bg-amber-500 text-white text-[10px] font-semibold">
                            <Download size={10}/> Download
                          </a>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>

          {/* Tanda tangan */}
          <Card>
            <p className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest mb-3">Tanda Tangan</p>
            <div className="grid grid-cols-3 gap-2">
              {[
                { label: 'Dibuat',      name: sub.pemohon?.name,    jabatan: sub.pemohon?.jabatan,    done: true },
                { label: 'Verifikator', name: sub.verifikator?.name,jabatan: sub.verifikator?.jabatan,done: !!sub.verifikator_id },
                { label: 'Approval',
                  name:    (wfSub && !wfSub.perlu_approval) ? '—' : sub.approver?.name,
                  jabatan: (wfSub && !wfSub.perlu_approval) ? 'Tanpa persetujuan' : sub.approver?.jabatan,
                  done:    !!sub.approver_id,
                  isReject: sub.status === 'Ditolak' },
              ].map((sig, i) => (
                <div key={i} className={`text-center p-2.5 rounded-xl border ${
                  sig.done ? sig.isReject ? 'bg-red-50 dark:bg-red-500/10 border-red-100 dark:border-red-500/20' : 'bg-emerald-50 dark:bg-emerald-500/10 border-emerald-100 dark:border-emerald-500/20'
                           : 'bg-slate-50 dark:bg-slate-800/60 border-slate-100 dark:border-slate-800'
                }`}>
                  <p className="text-[9px] text-slate-400 dark:text-slate-500 mb-1.5 leading-tight">{sig.label}</p>
                  <div className={`w-8 h-8 rounded-full mx-auto mb-1.5 flex items-center justify-center ${
                    sig.done ? sig.isReject ? 'bg-red-500' : 'bg-emerald-500' : 'bg-slate-200 dark:bg-slate-700'
                  }`}>
                    {sig.done ? <Check size={12} className="text-white"/> : <User size={10} className="text-slate-400 dark:text-slate-500"/>}
                  </div>
                  <p className={`text-[10px] font-bold ${
                    sig.done ? sig.isReject ? 'text-red-700 dark:text-red-300' : 'text-emerald-700 dark:text-emerald-300' : 'text-slate-400 dark:text-slate-500'
                  }`}>{sig.name || 'Menunggu...'}</p>
                  <p className="text-[9px] text-slate-400 dark:text-slate-500 mt-0.5">{sig.jabatan || ''}</p>
                </div>
              ))}
            </div>
          </Card>
        </div>
      )}

      {/* ── TAB: REVISI-N ─────────────────────────────────────── */}
      {activeRevision && (
        <RevisiPanel
          snapshot={activeRevision}
          sub={sub}
          user={user}
          onAction={load}
        />
      )}

      {/* ── TAB: NOTA & BAYAR ─────────────────────────────────── */}
      {activeTab === 'nota' && (
        <PaymentPanel sub={sub} user={user} onRefresh={load}/>
      )}

      {/* ── TAB: CHAT ─────────────────────────────────────────── */}
      {activeTab === 'chat' && (
        <Card padding={false} className="flex flex-col">
          <div className="px-4 py-3 border-b border-slate-50 dark:border-slate-800">
            <p className="text-sm font-bold text-slate-700 dark:text-slate-200">Diskusi Pengajuan</p>
            <p className="text-xs text-slate-400 dark:text-slate-500 mt-0.5">Antara Pemohon, Verifikator & Approval</p>
          </div>
          <div ref={chatRef} className="px-4 py-3 space-y-3 min-h-[240px] max-h-[400px] overflow-y-auto">
            {msgs.length === 0 && (
              <div className="flex items-center justify-center h-32 text-slate-400 dark:text-slate-500 text-sm">
                Belum ada pesan
              </div>
            )}
            {sortedMsgs.map((m, i) => {
              const isMe = m.user?.id === user.id;
              if (m.is_system) return (
                <div key={i} className="text-center">
                  <span className="text-[11px] text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-slate-800 px-3 py-1 rounded-full inline-block">
                    {m.message}
                  </span>
                </div>
              );
              const colors = {
                Operasional: 'bg-amber-400', Verifikator: 'bg-blue-500',
                Approval: 'bg-emerald-500', Admin: 'bg-violet-500',
              };
              return (
                <div key={i} className={`flex gap-2 items-end ${isMe ? 'flex-row-reverse' : ''}`}>
                  <div className={`w-7 h-7 rounded-full ${colors[m.user?.role] || 'bg-slate-400'} flex items-center justify-center flex-shrink-0 text-[10px] font-bold text-white`}>
                    {m.user?.avatar_initials || '?'}
                  </div>
                  <div className={`max-w-[72%] flex flex-col ${isMe ? 'items-end' : 'items-start'}`}>
                    <p className="text-[10px] text-slate-400 dark:text-slate-500 mb-1">{m.user?.name}</p>
                    
                    <div className={`px-3 py-2 text-sm rounded-2xl leading-relaxed whitespace-pre-wrap break-words ${
                      isMe ? 'bg-amber-500 text-white rounded-br-sm' : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 rounded-bl-sm'
                    }`}>{m.message}</div>
                    <p className="text-[9px] text-slate-300 dark:text-slate-600 mt-1">{fmtDateTime(m.created_at)}</p>
                  </div>
                </div>
              );
            })}
          </div>
          {user.role !== 'Pengawas' && (
          <div className="px-4 py-3 border-t border-slate-50 dark:border-slate-800 flex gap-2">
            <textarea value={msg} onChange={e => setMsg(e.target.value)}
              onKeyDown={e => { 
                if (e.key === 'Enter' && !e.shiftKey) { 
                  e.preventDefault(); 
                  sendMsg(); 
              } }}
              placeholder="Ketik pesan... (Enter untuk kirim)"
              className="flex-1 px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-500 text-sm text-slate-800 dark:text-slate-100 outline-none focus:border-amber-400"/>
            <button onClick={sendMsg} disabled={!msg.trim()}
              className="w-10 h-10 rounded-xl bg-amber-500 disabled:bg-slate-200 dark:disabled:bg-slate-800 flex items-center justify-center transition-colors flex-shrink-0">
              <Send size={15} className={msg.trim() ? 'text-white' : 'text-slate-400 dark:text-slate-500'}/>
            </button>
          </div>
          )}
        </Card>
      )}
    </div>
  );
}
