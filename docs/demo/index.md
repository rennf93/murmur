# Dashboard demo

This is the real dashboard, running on invented data. Nothing is installed and nothing is sent anywhere. What you do stays until you close the tab. Some things the demo cannot do, such as running murmur commands.

<style>
#demo img { width: 100%; border: 1px solid var(--md-default-fg-color--lightest); border-radius: 8px; }
#demo iframe { width: 100%; height: 640px; border: 1px solid var(--md-default-fg-color--lightest); border-radius: 8px; }
[data-md-color-scheme="default"] #demo .dark, [data-md-color-scheme="slate"] #demo .light { display: none; }
#demo-try[hidden] { display: none; }
@media screen and (max-width: 767px) { #demo-try { display: none; } }
</style>

<div id="demo">
<p><img class="light" src="preview-light.png" alt="The dashboard's Overview: what needs you, a map of who is live, recent usage and what happened since you left" width="1280" height="800"><img class="dark" src="preview-dark.png" alt="The Overview in the dark theme: what needs you, a map of who is live, recent usage and what happened since you left" width="1280" height="800"></p>
</div>

<p><button type="button" id="demo-try" class="md-button" hidden>Try it</button> <a class="md-button" href="app/">Open it full size</a> <span id="demo-note" role="status"></span></p>

<script>
(() => {
  const button = document.getElementById('demo-try');
  button.hidden = false;
  button.addEventListener('click', () => {
    if (!navigator.onLine) {
      document.getElementById('demo-note').textContent = 'You are offline, so the demo cannot load.';
      return;
    }
    const frame = document.createElement('iframe');
    frame.src = 'app/';
    frame.title = 'murmur dashboard demo';
    document.getElementById('demo').replaceChildren(frame);
    button.hidden = true;
    frame.focus();
  });
})();
</script>
