// Log estruturado: uma linha JSON por evento, fácil de filtrar e de ler
// em qualquer coletor de logs. Nunca registre segredos ou dados pessoais aqui.
function log(level, event, fields = {}) {
  const entry = { ts: new Date().toISOString(), level, event, ...fields };
  const line = JSON.stringify(entry);
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

module.exports = { log };
