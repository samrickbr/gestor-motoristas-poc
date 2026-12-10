# AGENTS.md — RIC local

## Papel e escopo autorizado

Atue como implementador técnico. O usuário é responsável pelo produto e autorizou expressamente iniciar o aplicativo real do RIC. As Etapas 1 e 2 estão autorizadas: núcleo financeiro local, planejamento, ajuste de saldo, contas previstas, metas, cofres e orçamentos, conforme os limites dos pedidos correspondentes.

Não transformar esta etapa em outra POC nem iniciar etapas futuras do RIC sem autorização. Jornada permanece indisponível sem conteúdo simulado. Mais pode conter preferências, backup B.2.2 e referências históricas existentes.

## Contexto e preservação

- Projeto React, TypeScript, Vite, PWA com Service Worker manual e IndexedDB.
- Reutilizar o domínio financeiro e `LedgerRepository` existentes. Não criar uma segunda fonte de verdade para saldos.
- Preservar operações existentes e funcionalidades de POC-01 a POC-06 B.2.2. Nunca limpar, reinicializar ou apagar dados persistidos.
- Se necessário, fazer apenas migração aditiva e compatível.
- POC-01 a POC-05 permanecem como referência histórica. Não ampliar ferramentas ou cenários de demonstração sem pedido.
- Preservar criptografia e formato de exportação B.2.2; backups antigos devem continuar válidos.

## Regras técnicas

- Valores em centavos inteiros seguros; nunca calcular dinheiro com ponto flutuante.
- Operações contábeis balanceadas por moeda e commits atômicos entre operação, partidas, outbox e estado.
- Diário append-only, idempotência, proteção de estorno e reconstrução dos saldos a partir das partidas.
- Carteiras podem ser editadas ou desativadas, mas sua identidade e o histórico financeiro confirmado são preservados.
- Abertura inicial é posição de abertura, não receita. Reserva de capital é transferência entre contas de saldo livre e reservado, não despesa.
- Persistência local/offline; sem backend, Firebase, serviços pagos, pagamentos ou autenticação.
- Não adicionar dependências sem justificativa e aprovação específica.
- Não alterar o SIGIN.

## Qualidade e validação

- TypeScript explícito, interface mobile-first, acessível e responsiva.
- Mostrar carregamento, erro, sucesso e estados vazios. Confirmar operações financeiras antes de persistir.
- Preservar os três temas e tokens semânticos.
- Executar testes pertinentes e a suíte existente, `npm run lint`, `npm run build` e `git diff --check` ao concluir a etapa.
- Não declarar validação sem apresentar resultados observados.

## Git e entrega

- Não fazer commit, push, merge, deploy, reset nem mudança de branch.
- Preservar modificações preexistentes no workspace.
- Relatar comportamento implementado, arquivos principais, validações, migrações, limitações e instruções de uso.
- Não utilizar dados financeiros reais.
