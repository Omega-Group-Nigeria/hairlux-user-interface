/**
 * "Are you satisfied with your service?" (feedback.html and the web app's
 * My Bookings). Yes finishes at once; Not satisfied opens a short report.
 * Everything about the booking is already known, so nothing is asked twice.
 *
 *   ServiceFeedback.mount(el, view, send, onDone)
 *     view: the API's feedback request
 *     send: function (FormData) => Promise<{ satisfied, complaintCode, photosFailed }>
 */
window.ServiceFeedback = (function () {
  'use strict';
  const MAX_BYTES = 10 * 1024 * 1024;
  const CSS = '.sf{text-align:center;color:#1a1a1a}.sf-meta{font-size:13px;color:#6b6b6b;line-height:1.6;margin-bottom:18px}.sf h2{font-size:19px;line-height:1.35;margin:0 0 6px;font-weight:700}' +
    '.sf-btn{display:block;width:100%;min-height:48px;border-radius:100px;padding:12px 20px;font:600 14px/1.3 inherit;font-family:inherit;cursor:pointer;margin-top:10px;border:1px solid #2d3622;background:#2d3622;color:#fff}' +
    '.sf-btn.alt{background:none;color:inherit;border-color:#b9bfb0}.sf-btn:disabled{opacity:.6;cursor:default}.sf-btn:focus-visible,.sf textarea:focus-visible,.sf-link:focus-visible{outline:2px solid #9d8248;outline-offset:2px}' +
    '.sf-link{background:none;border:0;color:inherit;text-decoration:underline;font:inherit;font-size:13px;cursor:pointer;margin-top:12px;padding:8px}.sf form{text-align:left}.sf label{display:block;font-size:13px;font-weight:600;margin:14px 0 6px}' +
    '.sf textarea{width:100%;box-sizing:border-box;border:1px solid #b9bfb0;border-radius:12px;padding:12px;font:inherit;font-size:16px;background:#fff;color:#1a1a1a;resize:vertical}.sf input[type=file]{font-size:13px;max-width:100%}.sf-hint{font-size:12px;color:#6b6b6b;margin-top:4px}' +
    '.sf-files{list-style:none;margin:8px 0 0;padding:0;font-size:13px}.sf-files li{display:flex;justify-content:space-between;gap:10px;align-items:center;overflow-wrap:anywhere}.sf-files .sf-link{margin:0}.sf-error{color:#b71c1c;font-size:13px;margin-top:10px;min-height:1em}' +
    '[data-theme="dark"] .sf{color:#f2f2f2}[data-theme="dark"] .sf-meta,[data-theme="dark"] .sf-hint{color:#a7adb8}[data-theme="dark"] .sf-btn{background:#9d8248;border-color:#9d8248}[data-theme="dark"] .sf-btn.alt{background:none;border-color:#4a505b}[data-theme="dark"] .sf textarea{background:#14171c;color:#f2f2f2;border-color:#4a505b}[data-theme="dark"] .sf-error{color:#ef8a80}';

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function mount(el, view, send, onDone) {
    if (!document.getElementById('sf-css')) {
      const style = document.createElement('style');
      style.id = 'sf-css'; style.textContent = CSS; document.head.appendChild(style);
    }
    const when = new Date(view.serviceAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
    const meta = '<div class="sf-meta">' + [view.services.join(', '), view.branchName, when].filter(Boolean).map(esc).join('<br>') + '</div>';
    const finish = (title, text) => { el.innerHTML = '<div class="sf" role="status"><h2>' + esc(title) + '</h2><div class="sf-meta" style="margin:0">' + esc(text) + '</div></div>'; if (onDone) onDone(); };

    if (view.answered) return finish('You have already answered', view.complaint ? 'Your report number is ' + view.complaint.code + '. Our team is looking into it.' : 'Thank you for telling us.');
    if (view.expired) return finish('This link has expired', 'Please contact us directly and we will help.');

    function ask() {
      el.innerHTML = '<div class="sf"><h2>' + esc(view.question) + '</h2>' + meta + '<button type="button" class="sf-btn" data-yes>Yes, satisfied</button><button type="button" class="sf-btn alt" data-no>Not satisfied</button><div class="sf-error" role="alert"></div></div>';
      el.querySelector('[data-no]').onclick = report;
      el.querySelector('[data-yes]').onclick = async function () {
        const form = new FormData(); form.append('satisfied', 'true');
        const buttons = el.querySelectorAll('button'); buttons.forEach((b) => { b.disabled = true; });
        try { await send(form); finish('Thank you', 'We are glad you loved it. See you again soon.'); } catch (e) { el.querySelector('.sf-error').textContent = e.message; buttons.forEach((b) => { b.disabled = false; }); }
      };
    }

    function report() {
      let photos = [];
      el.innerHTML = '<div class="sf"><h2>We are sorry</h2>' + meta + '<form novalidate><label for="sf-text">What went wrong?</label><textarea id="sf-text" rows="5" maxlength="3000"></textarea>' +
        '<label for="sf-photos">Pictures (optional)</label><input type="file" id="sf-photos" accept="image/jpeg,image/png" multiple><div class="sf-hint">Up to ' + view.maxPhotos + ' JPG or PNG pictures, 10 MB each.</div><ul class="sf-files"></ul>' +
        '<div class="sf-error" role="alert"></div><button class="sf-btn">Submit Report</button></form><button type="button" class="sf-link" data-back>Back</button></div>';
      const error = el.querySelector('.sf-error'), list = el.querySelector('.sf-files'), input = el.querySelector('#sf-photos'), text = el.querySelector('#sf-text');
      const draw = () => {
        list.innerHTML = photos.map((f, i) => '<li><span>' + esc(f.name) + '</span><button type="button" class="sf-link" data-i="' + i + '" aria-label="Remove ' + esc(f.name) + '">Remove</button></li>').join('');
        list.querySelectorAll('[data-i]').forEach((b) => { b.onclick = () => { photos.splice(Number(b.dataset.i), 1); draw(); }; });
      };
      input.onchange = () => {
        error.textContent = '';
        for (const f of input.files) {
          if (!/\.(jpe?g|png)$/i.test(f.name)) error.textContent = f.name + ' is not a JPG or PNG picture.';
          else if (f.size > MAX_BYTES) error.textContent = f.name + ' is larger than 10 MB.';
          else if (photos.length >= view.maxPhotos) error.textContent = 'You can attach up to ' + view.maxPhotos + ' pictures.';
          else photos.push(f);
        }
        input.value = ''; draw();
      };
      el.querySelector('[data-back]').onclick = ask;
      text.focus();
      el.querySelector('form').onsubmit = async (e) => {
        e.preventDefault();
        if (text.value.trim().length < 5) { error.textContent = 'Tell us what went wrong.'; text.focus(); return; }
        const button = el.querySelector('.sf-btn'); button.disabled = true; button.textContent = 'Sending...'; error.textContent = '';
        const form = new FormData(); form.append('satisfied', 'false'); form.append('description', text.value.trim());
        photos.forEach((f) => form.append('photos', f));
        try {
          const r = await send(form);
          finish('Report received', 'Your report number is ' + r.complaintCode + '. Our team will look into it.' + (r.photosFailed ? ' Some pictures could not be saved, but your report was.' : ''));
        } catch (err) { error.textContent = err.message; button.disabled = false; button.textContent = 'Submit Report'; }
      };
    }
    ask();
  }

  /** One request to the API; a clear message on failure. */
  async function call(path, options) {
    let res;
    try { res = await fetch(API_CONFIG.BASE_URL + path, options); } catch (_) { throw new Error('Could not reach Hairlux. Check your connection and try again.'); }
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((Array.isArray(body.message) ? body.message.join('. ') : body.message) || 'Something went wrong. Please try again.');
    return body.data;
  }
  return { mount, call };
})();
