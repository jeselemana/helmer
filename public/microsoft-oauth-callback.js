(() => {
  const fragment = location.hash.slice(1);
  history.replaceState(null, "", location.pathname);
  if (!fragment || fragment.length > 32768) return;

  const parameters = new URLSearchParams(fragment);
  const fields = ["state", "code", "error", "session_state"];
  if (fields.some(name => parameters.getAll(name).length > 1)) return;
  const form = document.createElement("form");
  form.method = "POST";
  form.action = "/api/auth/microsoft/callback";
  for (const name of fields) {
    const value = parameters.get(name);
    if (value === null) continue;
    const field = document.createElement("input");
    field.type = "hidden";
    field.name = name;
    field.value = value;
    form.append(field);
  }
  document.body.append(form);
  form.submit();
})();
