// For offline.html: the page's own security policy allows no inline script.
if ((navigator.language || '').toLowerCase().startsWith('vi')) {
  document.documentElement.lang = 'vi';
  document.getElementById('title').textContent = 'jota chưa chạy';
  document.getElementById('body').innerHTML = 'Mở jota từ menu ứng dụng, hoặc chạy <code>jota</code> trong terminal.';
  document.getElementById('hint').textContent = 'Trang này sẽ tự tải lại khi jota đã chạy.';
  document.getElementById('retry').textContent = 'Thử lại';
}
setInterval(function () {
  fetch('/api/health', { cache: 'no-store' })
    .then(function (r) { if (r.ok) location.reload(); })
    .catch(function () {});
}, 3000);
document.getElementById('retry').addEventListener('click', function () {
  location.reload();
});
