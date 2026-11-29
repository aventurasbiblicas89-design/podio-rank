import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { kv } from '@vercel/kv';

// Preços em reais. Se mudar, mude também no index.html.
const produtos = {
  pt: { titulo: 'E-book Deus Está Conosco (Português)', preco: 14.9 },
  es: { titulo: 'E-book Dios Está con Nosotros (Español)', preco: 14.9 },
  plano: { titulo: 'E-book Plano da Salvação', preco: 14.9 },
  'livro-pt': { titulo: 'E-book animado Guarda o Teu Coração (Português)', preco: 19.9 },
  'livro-es': { titulo: 'E-book animado Guarda tu Corazón (Español)', preco: 19.9 },
  'livro-en': { titulo: 'Animated e-book Guard Your Heart (English)', preco: 19.9 },
  kesef: { titulo: 'E-book Dinheiro com Propósito (Método KÉSEF)', preco: 19.9 },
};

const SITE = 'https://www.podiorank.com.br';
const pagamento = (id) =>
  fetch(`https://api.mercadopago.com/v1/payments/${id}`, {
    headers: { Authorization: `Bearer ${process.env.MP_ACCESS_TOKEN}` },
  }).then((r) => r.json());
const idioma = (ref) => (ref.endsWith('-es') ? 'es' : ref.endsWith('-en') ? 'en' : 'pt');
const ehNosso = (ref) => ref.startsWith('ebook-') || ref.startsWith('livro-') || ref.startsWith('plano-') || ref.startsWith('kesef-');

// Link de download assinado (HMAC) com validade. Chave: DOWNLOAD_SECRET (ou, se faltar, o próprio MP_ACCESS_TOKEN).
const CHAVE = () => process.env.DOWNLOAD_SECRET || process.env.MP_ACCESS_TOKEN || '';
const assina = (pid, exp) => crypto.createHmac('sha256', CHAVE()).update(`${pid}.${exp}`).digest('hex').slice(0, 32);
const igual = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
const JANELA_RETORNO = 30 * 60 * 1000; // quem acabou de pagar baixa direto na volta do Mercado Pago
const VALIDADE_LINK = 7 * 24 * 60 * 60 * 1000; // link do e-mail do PDF vale 7 dias
const VALIDADE_LIVRO = 365 * 24 * 60 * 60 * 1000; // o livro animado abre no navegador, então o link vale 1 ano

const emails = {
  pt: ['Seu e-book está pronto', 'Obrigado pela compra! Acesse seu e-book aqui:', 'Abrir e-book'],
  es: ['Tu e-book está listo', '¡Gracias por tu compra! Accede a tu e-book aquí:', 'Abrir e-book'],
  en: ['Your e-book is ready', 'Thank you for your purchase! Open your e-book here:', 'Open e-book'],
};

export default async function handler(req, res) {
  const acao = req.query.acao;

  // 1) Criar o pagamento no Mercado Pago
  if (acao === 'checkout') {
    if (req.method !== 'POST') return res.status(405).json({ erro: 'Método não permitido' });
    try {
      const id = produtos[req.body?.id] ? req.body.id : 'pt';
      const p = produtos[id];
      const ref = id.startsWith('livro-') ? id : id === 'plano' ? 'plano-pt' : id === 'kesef' ? 'kesef-pt' : `ebook-${id}`;
      const r = await fetch('https://api.mercadopago.com/checkout/preferences', {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.MP_ACCESS_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: [{ title: p.titulo, quantity: 1, unit_price: p.preco, currency_id: 'BRL' }],
          external_reference: ref,
          back_urls: { success: `${SITE}/obrigado.html`, pending: `${SITE}/obrigado.html`, failure: `${SITE}/` },
          auto_return: 'approved',
          notification_url: `${SITE}/api/ebook?acao=webhook`,
          statement_descriptor: id === 'kesef' ? 'EBOOK DINHEIRO PROP' : id === 'plano' ? 'EBOOK PLANO SALVACAO' : id.startsWith('livro-') ? 'EBOOK GUARDA CORACAO' : 'EBOOK DEUS CONOSCO',
        }),
      });
      const d = await r.json();
      if (!d.init_point) return res.status(500).json({ erro: 'Falha ao criar pagamento' });
      return res.status(200).json({ url: d.init_point });
    } catch (e) {
      return res.status(500).json({ erro: 'Erro interno' });
    }
  }

  // 2) Entregar o arquivo (só com pagamento aprovado): PDF ou livro animado
  if (acao === 'download') {
    const pid = String(req.query.payment_id || '').replace(/\D/g, '');
    if (!pid) return res.status(400).send('Pagamento não informado.');
    try {
      const pay = await pagamento(pid);
      const ref = String(pay.external_reference || '');
      if (pay.status !== 'approved' || !ehNosso(ref))
        return res.status(402).send('Pagamento ainda não aprovado.');
      const t = String(req.query.t || ''), e = Number(req.query.e || 0);
      const linkValido = t && e > Date.now() && CHAVE() && igual(t, assina(pid, e));
      const aprovadoEm = pay.date_approved ? new Date(pay.date_approved).getTime() : 0;
      const recente = aprovadoEm && Date.now() - aprovadoEm < JANELA_RETORNO;
      if (!linkValido && !recente)
        return res.status(403).send('Link expirado. Fale com a gente pelo WhatsApp ou e-mail da página de reembolso que reenviamos.');
      const lang = idioma(ref);
      if (ref.startsWith('kesef-')) {
        const arq = path.join(process.cwd(), 'api', '_kesef.pdf');
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', 'attachment; filename="Dinheiro-com-Proposito.pdf"');
        return res.status(200).send(fs.readFileSync(arq));
      }
      if (ref.startsWith('livro-')) {
        const arq = path.join(process.cwd(), 'api', `_livro-coracao-${lang}.html`);
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'private, no-store');
        return res.status(200).send(fs.readFileSync(arq));
      }
      if (ref.startsWith('plano-')) {
        const arq = path.join(process.cwd(), 'api', '_plano-salvacao.pdf');
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', 'attachment; filename="Plano-da-Salvacao.pdf"');
        return res.status(200).send(fs.readFileSync(arq));
      }
      const arquivo = path.join(process.cwd(), 'api', `_ebook-${lang}.pdf`);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${lang === 'es' ? 'Dios-Esta-Con-Nosotros' : 'Deus-Esta-Conosco'}.pdf"`);
      return res.status(200).send(fs.readFileSync(arquivo));
    } catch (e) {
      return res.status(500).send('Erro ao entregar o arquivo.');
    }
  }

  // 3) Aviso do Mercado Pago: manda o e-mail com o link
  if (acao === 'webhook') {
    try {
      const pid = req.body?.data?.id || req.query['data.id'] || req.query.id;
      if (!pid) return res.status(200).end();
      const pay = await pagamento(pid);
      const ref = String(pay.external_reference || '');
      const email = pay.payer?.email;
      if (pay.status === 'approved' && ehNosso(ref) && email && process.env.RESEND_API_KEY) {
        let novo = 1;
        try { novo = await kv.sadd('ebook_enviados', String(pay.id)); } catch (e) {}
        if (novo === 1) {
          const [assunto, texto, botao] = emails[idioma(ref)];
          const exp = Date.now() + (ref.startsWith('livro-') ? VALIDADE_LIVRO : VALIDADE_LINK);
          const link = `${SITE}/obrigado.html?payment_id=${pay.id}&e=${exp}&t=${assina(pay.id, exp)}`;
          let enviado = false;
          try {
            const r = await fetch('https://api.resend.com/emails', {
              method: 'POST',
              headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
              body: JSON.stringify({
                from: (ref.startsWith('kesef-') ? 'Dinheiro com Propósito' : 'Deus Está Conosco') + ' <contato@podiorank.com.br>',
                to: [email],
                subject: assunto,
                html: `<p>${texto}</p><p><a href="${link}">${botao}</a></p>`,
              }),
            });
            enviado = r.ok;
          } catch (e) {}
          if (!enviado) {
            // falhou: libera para o Mercado Pago tentar de novo
            try { await kv.srem('ebook_enviados', String(pay.id)); } catch (e) {}
            return res.status(500).end();
          }
          // registro do pedido
          try {
            await kv.incr('ebook:vendas');
            await kv.hset(`pedido:${pay.id}`, { email, ref, valor: pay.transaction_amount, em: Date.now() });
            await kv.sadd('ebook:pedidos', String(pay.id));
          } catch (e) {}
        }
      }
    } catch (e) {}
    return res.status(200).end();
  }

  // 4) Visitantes do dia (únicos, horário de São Paulo)
  if (acao === 'visita' || acao === 'visitas') {
    try {
      const dia = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
      const chave = `visitas:${dia}`;
      if (acao === 'visita') {
        const vid = String(req.query.vid || '').slice(0, 40);
        if (vid) { await kv.sadd(chave, vid); await kv.expire(chave, 60 * 60 * 24 * 3); }
      }
      const n = await kv.scard(chave);
      res.setHeader('Cache-Control', 'no-store');
      return res.status(200).json({ n });
    } catch (e) {
      return res.status(200).json({});
    }
  }

  return res.status(404).end();
        }
