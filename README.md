# RIC — núcleo financeiro e planejamento local

Aplicativo local do RIC, desenvolvido sobre o diário append-only e a persistência IndexedDB existentes. O núcleo financeiro e o planejamento funcionam no navegador, offline após o carregamento e sem backend.

## Áreas

- **Início:** saldo total, disponível e reservado; receitas, despesas e resultado do dia; valores previstos a pagar e receber; progresso das metas; carteiras e movimentações recentes.
- **Financeiro:** carteiras, receitas, despesas, transferências, abertura e ajuste compensatório de saldo, reserva/liberação, histórico e filtros.
- **Planejamento:** contas a pagar e receber, metas, cofres e orçamentos por categoria e mês.
- **Jornada:** navegação presente com estado explícito de indisponibilidade.
- **Mais:** temas, exportação criptografada local B.2.2 e acesso às referências históricas POC.

## Carteiras e lançamentos

Na primeira abertura são criadas carteiras vazias de Dinheiro, Banco do Brasil, Nubank e Outras. Elas não geram lançamentos nem saldos presumidos. É possível renomear e identificar carteiras, desativá-las sem perder o histórico e criar novas com saldo de abertura opcional.

O saldo de abertura é uma posição inicial registrada e não entra no resultado operacional como receita. Receitas e despesas usam categorias; os detalhes podem ser expandidos no formulário. As transferências exigem carteiras diferentes e saldo livre suficiente e são gravadas como uma operação balanceada. Reserva e liberação movem valor entre contas de saldo livre e reservado, sem classificar reserva como despesa ou liberação como receita.

**Ajustar saldo** compara a posição atual com o valor real informado e exige motivo e confirmação. A diferença é gravada como operação `AJUSTE_SALDO`, com partidas balanceadas e chave idempotente; o histórico original permanece intacto e o ajuste não entra como receita ou despesa. Reduções só usam o saldo disponível. Se o ajuste exigiria consumir valores reservados, ele é rejeitado até que a reserva seja liberada explicitamente. O saldo observado é revalidado na transação IndexedDB antes do commit.

Os valores são convertidos de texto brasileiro diretamente para centavos inteiros. Saldos e resultado são reconstruídos das partidas financeiras persistidas. Operações confirmadas não podem ser editadas ou apagadas; a aplicação confirma lançamentos antes de gravá-los.

## Planejamento

Contas a pagar e a receber são previsões e não alteram saldos ou resultado. A confirmação da baixa cria uma despesa ou receita normal e atualiza o status da previsão na mesma transação do diário. Recorrências mensais criam a próxima previsão somente quando a ocorrência atual é efetivada.

Metas são controles de planejamento e não geram partidas. O progresso soma os valores em cofres vinculados. Cada cofre movimenta saldo entre a conta disponível da carteira e uma conta própria no ledger, sem registrar despesa nem duplicar os valores reservados. Orçamentos por categoria e mês acompanham despesas confirmadas líquidas de estornos e exibem alertas a partir de 80% do limite.

O painel distingue saldos disponíveis e reservados, resultado do dia, previsões a pagar/receber e progresso das metas. Valores previstos não são apresentados como movimentos efetivados.

Operações de demonstração já gravadas pelas POC-03/05 são mantidas no banco e continuam disponíveis nas referências históricas, mas são identificadas e excluídas dos painéis e histórico do RIC para não parecerem movimentações reais do usuário.

## Persistência e compatibilidade

O diário continua usando as stores de operações, partidas, outbox e estado. Carteiras e dados de planejamento são campos opcionais acrescentados ao registro existente em `sync_state`; essa extensão é aditiva e não exige recriar o banco nem remover registros. Baixas previstas são gravadas na mesma transação que operação, partidas, evento de outbox e novo estado.

O backup atual usa schema 5 e preserva operações, partidas, carteiras, planejamento e o histórico completo do outbox, incluindo sequência por dispositivo e confirmações. Backups schema 4 continuam aceitos; eventos legados permanecem sem identidade de dispositivo e versão de payload quando esses dados não existiam. A criptografia e o envelope B.2.2 permanecem compatíveis. Em **Mais**, a restauração valida o arquivo antes de pedir confirmação explícita para substituir os dados financeiros e de planejamento locais; a substituição ocorre em uma transação IndexedDB.

O armazenamento é local à origem e ao dispositivo. Limpar dados do navegador pode remover o diário. Não use dados financeiros reais nesta versão.

## Referência de sincronização futura

A arquitetura opcional de conta e sincronização multidispositivo está documentada em [RIC-ARQUITETURA-SINCRONIZACAO.md](RIC-ARQUITETURA-SINCRONIZACAO.md). As decisões aprovadas sobre interpretação financeira e saldos estão em [RIC-SEMANTICA-CONTABIL-SALDOS.md](RIC-SEMANTICA-CONTABIL-SALDOS.md); são referências documentais e não significam que as visões estejam implementadas. Esses documentos não ativam backend, autenticação ou sincronização e registram os detalhes técnicos que ainda precisam de definição.

## Executar

Requisitos: Node.js e npm instalados.

```sh
npm install
npm run dev
```

Abra o endereço local mostrado pelo Vite. Para validar a PWA em produção:

```sh
npm run build
npm run preview -- --host 0.0.0.0
```

O build gera o Service Worker `dist/sw.js` com pré-cache de `index.html`, JavaScript, CSS, manifest, favicon e ícones. O registro e a instalação offline são específicos do navegador/dispositivo. `vite preview` pela rede local em HTTP não permite testar o Service Worker no iPhone: sirva a pasta `dist` em uma origem HTTPS autorizada antes de instalar pela Tela de Início. Aguarde o indicador **Pronto para funcionar offline** antes de desligar a conexão. Quando houver uma nova versão, use **Atualizar aplicativo**; a ação fica indisponível enquanto formulários financeiros estiverem abertos.

## Comandos de validação

```sh
npm test -- src/finance/ricLedger.test.ts src/finance/storage.test.ts src/finance/backup/snapshot.test.ts
npm test
npm run lint
npm run build
git diff --check
```

## Fora do escopo atual

Jornada, conciliação com jornadas, sincronização remota, autenticação e backend não estão implementados. Carteiras, previsões, metas, cofres e orçamentos não são sincronizados entre dispositivos. O código de recuperação do backup é controlado pelo fluxo B.2.2 e não é armazenado pela aplicação.
