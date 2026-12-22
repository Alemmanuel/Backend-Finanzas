const nodemailer = require('nodemailer');

// SMTP solo se usa en local (Render bloquea los puertos SMTP en el plan gratis).
const transporter = nodemailer.createTransport({
  host: process.env.EMAIL_SMTP_HOST,
  port: parseInt(process.env.EMAIL_SMTP_PORT),
  secure: false,
  auth: {
    user: process.env.EMAIL_ADDRESS,
    pass: process.env.EMAIL_PASSWORD
  }
});

function htmlToText(html) {
  return String(html)
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Envío por API HTTPS de Brevo (funciona en Render y en cualquier host con puerto 443).
async function sendViaBrevo(to, subject, html) {
  const senderEmail = process.env.BREVO_SENDER_EMAIL || process.env.EMAIL_ADDRESS;
  const senderName = process.env.EMAIL_FROM_NAME || 'Control de Finanzas';

  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'api-key': process.env.BREVO_API_KEY,
      'content-type': 'application/json',
      'accept': 'application/json'
    },
    body: JSON.stringify({
      sender: { email: senderEmail, name: senderName },
      to: [{ email: to }],
      subject,
      htmlContent: html,
      textContent: htmlToText(html)
    })
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Brevo API ${res.status}: ${body}`);
  }
  return res.json().catch(() => ({}));
}

async function sendMail(to, subject, html) {
  if (process.env.BREVO_API_KEY) {
    return sendViaBrevo(to, subject, html);
  }
  return transporter.sendMail({
    from: process.env.EMAIL_ADDRESS,
    to,
    subject,
    html
  });
}

module.exports = { sendMail, transporter };
