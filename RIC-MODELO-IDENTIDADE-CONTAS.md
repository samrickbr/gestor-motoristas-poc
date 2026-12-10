# RIC — Modelo de identidade das contas contábeis

**Finalidade:** proposta documental para a definição de identidade estável das contas locais e sua futura sincronização multidispositivo. Não altera o ledger, IndexedDB, backups ou regras financeiras.

**Atualização posterior:** as decisões aprovadas em `RIC-CONTRATO-CATALOGO-CONTAS.md` prevalecem sobre recomendações anteriores deste documento quanto à persistência do catálogo, estado da conta, novas escritas com IDs desconhecidos e aliases/merge. Nesta etapa, a resolução é dinâmica e não há catálogo persistido.

## Como ler este documento

- **Fato encontrado no código:** estrutura ou comportamento efetivamente observado.
- **Inferência:** consequência provável para identidade, compatibilidade ou sincronização.
- **Recomendação:** caminho técnico sugerido, ainda sem aprovação do usuário.
- **Decisão aprovada:** decisão já registrada pelo usuário. Neste tema, o escopo geral de sincronizar o estado financeiro está aprovado; este documento não registra aprovação prévia de um catálogo ou formato de IDs.

O modelo remoto permanece futuro e opcional. As tabelas mencionadas em `RIC-ARQUITETURA-SINCRONIZACAO.md` continuam propostas, e a decisão de sincronizar carteiras e planejamento não determina por si só como o catálogo de contas será armazenado.

## 1. Situação atual encontrada no código

### Tipo e armazenamento

**Fato:** `src/finance/domain.ts` declara `Account` somente como `{ id: string; name: string }`. O tipo não inclui natureza contábil, moeda, proprietário, categoria, status ou relação com carteira/cofre. O repositório não persiste uma store/catálogo de `Account`.

As partidas persistem `accountId: string`, lado, valor em centavos e moeda. A validação aceita qualquer `accountId` textual não vazio. Não verifica se existe conta correspondente, se está ativa, se a conta aceita aquela moeda ou se o lado é apropriado à sua natureza.

`reconstructBalances` agrega partidas pela chave composta `accountId + currency`, somando débitos e subtraindo créditos. O comentário do domínio define o resultado como projeção provisória débito-positivo/crédito-negativo, não como saldo financeiro definitivo; natureza normal das contas e interpretação financeira ainda precisam de definição.

### Carteiras e IDs derivados

**Fato:** carteiras são objetos guardados em `sync_state`, com `id`, `name`, `identifier`, `active`, `createdAt` e `updatedAt`. A identidade de uma carteira é `Wallet.id`; nome e identificador são metadados editáveis. Quatro carteiras padrão usam IDs fixos; novas carteiras usam UUID v4.

As funções de `ricLedger.ts` derivam `wallet:<walletId>` para conta de saldo livre e `reserve:<walletId>` para conta de reserva associada à carteira. Os IDs derivados não são gravados em catálogo: aparecem nas partidas como strings. Desativar carteira altera `active`, sem apagar a carteira ou suas partidas. As operações novas exigem carteira ativa, mas o histórico mantém o ID de conta antigo.

### Cofres

**Fato:** cofre é um objeto de planejamento com ID próprio, nome, objetivo, `walletId`, `createdAt` e `goalId` opcional. A conta correspondente é derivada como `safe:<safeId>`. Movimentos no cofre geram operações e partidas entre essa conta e `wallet:<walletId>`.

Conta de reserva `reserve:<walletId>` e conta de cofre `safe:<safeId>` são identidades distintas no código. Ambas representam valores separados do livre em certos fluxos, mas não podem ser colapsadas em um único ID sem reinterpretação de operações já registradas. O cofre tem identidade própria e pode referenciar uma carteira e uma meta.

### Contas de resultado e contrapartida

**Fato:** os IDs estáticos observados em `ricLedger.ts` são:

- `income`: contrapartida creditada em receitas;
- `expenses`: contrapartida debitada em despesas;
- `opening-equity`: contrapartida creditada na posição de abertura;
- `balance-adjustment-equity`: contrapartida do ajuste, com lado oposto ao da carteira.

As operações de abertura e ajuste mantêm tipo, partidas e detalhes correspondentes; a abertura não é receita, e ajuste não é receita/despesa. Esses IDs são usados também por projeções e validação de snapshot, logo sua alteração pode afetar leitura de operações e backups históricos.

### Estornos e histórico

**Fato:** estorno é uma operação nova que aponta para a original e inverte os lados de cada partida, mantendo `accountId`, moeda e valor. O repositório impõe unicidade local para `reversesOperationId`; a validação do snapshot exige a inversão correspondente. O diário é append-only.

**Inferência:** o significado histórico depende de manter literalmente iguais os IDs das contas das partidas originais e do estorno. Trocar o ID de uma conta sem compatibilidade de leitura ou mapeamento não é uma simples mudança de rótulo.

## 2. Inventário dos IDs de contas existentes

O inventário abaixo lista os formatos produzidos pelo código atual. O tipo de domínio também aceita IDs arbitrários em dados históricos/importados; portanto não é uma enumeração exaustiva de todas as strings que possam existir no IndexedDB.

| ID ou padrão | Origem / relacionamento | Uso e estabilidade observados |
|---|---|---|
| `wallet-cash`, `wallet-bb`, `wallet-nubank`, `wallet-other` | IDs fixos de carteiras padrão. | São IDs de carteira, não `accountId` diretamente; a conta livre resultante é `wallet:<um desses IDs>`. Recriar carteira com mesmo ID mantém identidade lógica. |
| `wallet:<walletId>` | `walletAccount(walletId)`. | Saldo livre da carteira; `walletId` pode ser padrão fixo ou UUID v4 de carteira criada pelo usuário. |
| `reserve:<walletId>` | `reserveAccount(walletId)`. | Reserva associada à carteira; inclui o mesmo ID da carteira, não ID independente. |
| `safe:<safeId>` | `safeAccount(safeId)`. | Saldo do cofre; `safeId` é UUID v4 nos fluxos atuais e corresponde ao objeto `Safe`. |
| `income` | Constante textual em movimento de receita e validação de snapshot. | Conta de resultado de receita. |
| `expenses` | Constante textual em movimento de despesa e validação de snapshot. | Conta de resultado de despesa. |
| `opening-equity` | Constante textual em abertura e testes. | Contrapartida de saldo inicial. |
| `balance-adjustment-equity` | Constante textual em ajuste e testes. | Contrapartida de ajuste compensatório. |
| Qualquer outro texto não vazio | Permitido por `EntryInput`/`validateOperation`; aparece também em fixtures e dados antigos. | O código não valida namespace, catálogo ou unicidade global. Não se deve presumir que todo ID desconhecido seja inválido ou descartável. |

**Fato adicional:** IDs de operação são UUID v4 nos fluxos do RIC; IDs de partidas são materializados como `<operationId>:<índice>`. Isso não torna automaticamente `accountId` UUID: os IDs atuais de conta são principalmente chaves legíveis/derivadas.

## 3. Alternativas avaliadas

### Alternativa A — Preservar os IDs textuais como identidade canônica

Tratar os valores atuais (`wallet:<id>`, `reserve:<id>`, `safe:<id>` e os quatro IDs estáticos) como IDs persistentes e não os substituir por IDs novos. Carteiras e cofres continuam sendo entidades cujo ID local compõe o ID da conta; constantes de contas internas continuam reservadas. Nome e rótulo seguem como atributos de exibição.

**Vantagens**

- Não exige reescrever partidas históricas, snapshots ou estornos.
- Preserva diretamente as chaves usadas pelo código atual e por validações existentes.
- Carteiras/cofres criados uma vez podem ser sincronizados com o ID original; os dispositivos passam a referenciar a mesma identidade.
- Menor migração e menor risco imediato à integridade.

**Limitações**

- Não cria catálogo persistido nem valida existência, natureza ou relação da conta.
- IDs textuais derivados deixam convenções de namespace implícitas; IDs arbitrários históricos continuam possíveis.
- Criar carteira/cofre offline em dois dispositivos produz IDs distintos, corretamente representando entidades diferentes, mas não há regra para mesclá-los como uma só entidade.
- Alterar o formato futuramente exige camada de compatibilidade duradoura.

**Migração:** nenhuma reescrita do ledger é necessária para reconhecer os IDs existentes; eventual validação/catalogação poderia ser aditiva. Qualquer validação estrita teria que tolerar os IDs antigos e dados desconhecidos.

**Impacto na sincronização:** baixo para dados existentes; exige que a entidade carteira/cofre e seu ID sejam replicados antes ou junto das operações que usam as contas derivadas, com retomada segura caso cheguem fora de ordem.

**Risco financeiro:** baixo se os IDs forem tratados como opacos e seus significados reservados não mudarem; médio se código cliente ou servidor inferir a semântica de forma permissiva/inconsistente.

### Alternativa B — Catálogo normalizado com IDs próprios de conta

Criar, no futuro, um registro explícito para cada conta, com ID persistente e atributos como tipo/natureza e relação com carteira/cofre. Partidas passariam a apontar para esse ID. Carteira/cofre e conta seriam entidades relacionadas, em vez de o ID da conta ser derivado de prefixo e ID pai.

**Vantagens**

- Permite validar existência, natureza, status, vínculo e outras regras em um ponto central.
- Separa claramente identidade de conta de nome exibido e de implementação da chave.
- Dá ao backend uma entidade explícita para autorização e restrições relacionais.
- Pode acomodar metadados contábeis e evolução de tipos de conta sem depender de parsing de strings.

**Limitações**

- O código atual não possui esse catálogo nem os atributos necessários; natureza normal ainda não está definida nem por `reconstructBalances`.
- Cria risco de duas identidades para a mesma conta (ID antigo e novo) e de divergência entre projeção local e catálogo remoto.
- Criação offline de carteiras/cofres exige que o catálogo de conta também seja criado localmente ou reconciliado depois.
- Nome, status ou tipo nunca podem ser usados como chave; regras de mesclagem e evolução exigem desenho adicional.

**Migração:** alta. Exigiria mapear cada `accountId` histórico para uma conta catalogada, preservar correspondência em operações e estornos, manter compatibilidade de snapshot/restore e definir como ler backups antigos. Uma troca direta das strings alteraria a identidade observada nas partidas.

**Impacto na sincronização:** maior consistência relacional quando completo, mas adiciona sincronização e ordenação de catálogo/entidades antes das partidas dependentes.

**Risco financeiro:** médio/alto durante migração, por possibilidade de mapeamento incorreto, duplicação ou mudança de natureza. Pode reduzir riscos de validação no futuro apenas após regras de conta serem definidas e testadas.

### Alternativa C — Camada de catálogo/validação compatível, mantendo os IDs atuais

Manter os `accountId` atuais como chaves canônicas das partidas, sem backfill/reescrita, mas definir futuramente um catálogo lógico que classifique essas chaves e relacione contas de carteira/cofre às entidades existentes. As partidas continuam usando os IDs antigos; catálogo e validações são aditivos. O catálogo pode ser local ou remoto, decisão ainda necessária.

**Vantagens**

- Preserva identidade em operações, estornos e backups.
- Introduz semântica explícita e validação sem migração de cada partida.
- Permite mapear contas dinâmicas a `walletId`/`safeId` e contas internas a tipos estáveis.
- É uma transição incremental entre chaves textuais e um modelo mais explícito.

**Limitações**

- Mantém dependência de chaves textuais legadas por tempo indeterminado.
- Precisa de regras para IDs desconhecidos, contas antigas sem cadastro e registros removidos/desativados.
- Se catálogo local e remoto forem fontes independentes, podem divergir; é necessário definir qual autoridade valida atributos sem criar segunda fonte de saldos.

**Migração:** baixa a moderada se o catálogo for aditivo e aceitar contas não classificadas para compatibilidade; aumenta se a adoção exigir alterar o snapshot ou rejeitar linhas antigas.

**Impacto na sincronização:** moderado. A sincronização preserva IDs atuais e pode replicar metadados de conta/entidade, mas precisa garantir disponibilidade do vínculo antes de validar partidas.

**Risco financeiro:** baixo a moderado se a camada for só classificadora e não recalcular lançamentos; sobe se metadados alterarem retroativamente interpretação de débito/crédito.

## 4. Modelo recomendado

**Recomendação, ainda sujeita à aprovação:** adotar a Alternativa C de forma incremental:

1. Preservar literalmente os `accountId` atuais como identidade canônica de partidas históricas e novas durante a transição. Não reescrever IDs de conta de operações existentes.
2. Reservar os IDs internos observados (`income`, `expenses`, `opening-equity`, `balance-adjustment-equity`) com semântica estável. Não reaproveitar essas chaves para outro propósito.
3. Manter as contas vinculadas a carteira/cofre derivadas das identidades persistentes já existentes: `wallet:<walletId>`, `reserve:<walletId>` e `safe:<safeId>`. Identidade da carteira/cofre é o ID da entidade pai; nome, objetivo, identificador bancário e status são atributos mutáveis, não identidade.
4. Sincronizar a entidade pai preservando seu ID original. Uma carteira/cofre criado offline em dispositivo diferente é uma entidade distinta até que exista um fluxo explícito para compartilhar ou mesclar identidades; nome semelhante não autoriza mesclagem.
5. Conforme decisão posterior, não persistir catálogo próprio nesta etapa. Resolver dinamicamente IDs internos por constantes, contas de carteira/reserva pela carteira e contas de cofre pelo cofre. Preservar IDs históricos desconhecidos; uma nova escrita que dependa deles exige cadastro explícito e validação da origem/referência. O ledger continua sendo a única fonte dos valores.
6. Não declarar natureza normal ou significado de saldo final antes de uma definição contábil aprovada. `debit` e `credit` são lados da partida; a projeção atual débito-positivo/crédito-negativo é provisória e não permite inferir por si só que todas as contas seguem a mesma natureza.

**Por que esta recomendação:** o código atual já contém identidades estáveis suficientes para ligar partidas a carteira/cofre e constantes internas. Reescrever para UUIDs próprios de conta traria migração de histórico e backups sem benefício comprovado nesta etapa, enquanto uma camada compatível pode adicionar validação mais tarde sem modificar a fonte dos saldos.

Esta recomendação histórica não escolhia schema, campos ou autoridade do catálogo. A decisão posterior define resolução dinâmica sem persistência nesta etapa, mas metadados remotos e contratos de sincronização continuam pendentes.

## 5. Estratégia de compatibilidade com dados históricos

**Recomendação:**

- Ler e preservar `accountId` exatamente como armazenado, inclusive valores que não correspondam aos padrões atuais.
- Não reescrever IDs em operações, partidas ou estornos. Estorno deve continuar invertendo lado mantendo a mesma conta/moeda/valor.
- Pela decisão posterior, não criar catálogo persistido nesta etapa; resolver dinamicamente as contas conhecidas e preservar IDs desconhecidos literalmente.
- Manter distinção entre as quatro carteiras padrão e carteiras personalizadas; não renomear nem recriar IDs padrão por tradução ou edição de nome.
- Tratar ausência de registro de carteira/cofre como condição de diagnóstico/compatibilidade, não como instrução para apagar partidas. Uma carteira inativa segue resolvível para histórico.
- Para migrar o legado remoto, inventariar cada ID efetivamente encontrado e associar semântica apenas quando confirmada por evidência de código/dados; IDs arbitrários não podem ser inferidos pelo prefixo de outros.
- Não criar aliases ou redirecionamentos nesta etapa. Qualquer substituição futura exige decisão explícita e preservação das referências históricas originais.

**Fato de compatibilidade:** backup schema 4 serializa `accountId` como texto dentro das partidas e valida estorno comparando igualdade literal de `accountId`; snapshot também valida referências de baixas usando IDs de carteira. Não há catálogo de contas separado no snapshot. Alterar identidade/formato exige preservar leitura desses backups, embora nenhum backup seja alterado nesta etapa.

## 6. Relação entre contas, carteiras, reservas e cofres

| Entidade/conta | Relação observada | Observação de integridade |
|---|---|---|
| Carteira `W` → `wallet:W.id` | Conta do saldo livre. Receita/transferência/abertura/ajuste e operações usuais podem afetá-la. | A chave deriva de ID estável da carteira; nome não deve definir identidade. Desativar não apaga a conta histórica. |
| Carteira `W` → `reserve:W.id` | Conta de reserva associada à mesma carteira. Reserva debita esta conta e credita a carteira livre; liberação faz o inverso. | Não é conta de resultado. Preservar `W.id` e distinguir da conta livre. |
| Cofre `S` → `safe:S.id` | Conta de saldo do cofre. O cofre também aponta para carteira e meta opcional. | Conta própria por cofre; reserva/liberação de cofre usa essa conta, não `reserve:<walletId>`. Não fundir IDs de cofres nem reassociar sem tratar movimentos existentes. |
| Resultado de receita `income` | Contrapartida de receita, creditada pelo fluxo atual. | ID interno fixo. Categoria é detalhe livre da operação, não uma conta diferente. |
| Resultado de despesa `expenses` | Contrapartida de despesa, debitada pelo fluxo atual. | ID interno fixo. Estornos invertem lados e compensam histórico. |
| Abertura `opening-equity` | Contrapartida da posição de abertura, creditada na abertura inicial. | Não classificar como receita. |
| Ajuste `balance-adjustment-equity` | Contrapartida de ajuste compensatório, com lado inverso ao da conta da carteira. | Motivo fica em detalhes; ajuste não deve se tornar receita/despesa por renomeação da conta. |

## 7. Natureza de débito/crédito e risco de interpretação

**Fato:** cada operação balanceia débito e crédito separadamente por moeda. `EntrySide` não associa uma natureza à conta. `reconstructBalances` soma débito e subtrai crédito para todas as contas, explicitamente como projeção provisória.

**Inferência:** essa fórmula única é útil para validar uma convenção operacional em fluxos específicos, mas não basta para exibir saldo financeiro semanticamente correto de contas de ativo, passivo, resultado ou patrimônio. A identidade da conta precisa permanecer separada de sua natureza e da regra de apresentação do saldo.

**Recomendação:** antes de sincronização remota com validação de conta, aprovar uma classificação contábil para cada tipo de conta e definir como tratar moeda, sinal e saldo exibido. Não inferir tipo de conta apenas pelo primeiro segmento textual em um sistema remoto sem validação de ID completo e compatibilidade histórica.

## 8. Impactos sobre backup e sincronização

### Backup

- Snapshot schema 4 armazena `accountId` em cada entrada, mas não catálogo de conta.
- Compatibilidade exige manter as strings e relações que o validador atual compara literalmente, inclusive estornos e baixas.
- Esta proposta não requer alteração do schema, envelope ou criptografia B.2.2. Qualquer catálogo futuro deve ser aditivo ou acompanhado de leitura compatível com snapshots existentes.
- Não incluir credenciais, chaves de recuperação ou segredos de sincronização em atributos de conta/backup sem decisão separada.

### Sincronização futura

- Escopo aprovado inclui operações/partidas e carteiras/metadados, previsões, metas, cofres e orçamentos. A identidade da conta deve ser reproduzível junto das entidades pai que a originam.
- Uma operação recebida que use `wallet:<id>`, `reserve:<id>` ou `safe:<id>` depende de resolver o mesmo ID da carteira/cofre no outro dispositivo. Falha temporária de ordenação não deve causar criação de conta diferente nem rejeição definitiva do histórico.
- IDs fixos de contas internas precisam ter semântica igual em todas as instalações e no servidor. Não podem ser criados por usuário nem renomeados para outro uso.
- Conta criada localmente em dois dispositivos com IDs de entidades diferentes deve permanecer distinta; sincronização por nome ou `identifier` pode fundir patrimônios não relacionados.
- Para novas entidades, precisa existir regra aprovada para gerar ID offline globalmente único e sincronizar a entidade antes/junto das operações que a referenciam. Os fluxos atuais usam UUID v4 para carteira/cofre criados pelo usuário, mas a adoção disso como contrato global ainda não foi aprovada.
- Backend/catalogação não deve ser uma segunda fonte de saldos: saldo continua derivado de partidas validadas; conta remota fornece identidade/atributos/relações, não valor autoritativo.

## 9. Pendências e decisões aprovadas posteriormente

1. **Identidade canônica e resolução local:** aprovado posteriormente; manter IDs textuais atuais e resolver contas dinamicamente sem reescrever partidas ou persistir catálogo nesta etapa.
2. **Semântica contábil:** natureza dos IDs internos, regra de saldo por tipo de conta e se o escopo suporta múltiplas moedas por carteira/conta.
3. **IDs das entidades futuras:** confirmar se IDs das carteiras/cofres criados offline devem continuar UUID v4 e como vincular/restaurar identidade entre instalações; confirmar tratamento das carteiras padrão fixas.
4. **Metadados e sincronização do catálogo:** campos remotos, propriedade, versionamento e representação de metadados não derivados continuam pendentes; nesta etapa não há catálogo persistido.
5. **Contas internas:** IDs permanecem reservados e resolvidos por constantes nesta etapa. Natureza formal das contas de abertura/ajuste continua pendente; contratos futuros de sincronização também.
6. **Ciclo de vida e exclusão:** aprovado que desativar carteira não exclui carteira, ID, contas derivadas nem referências históricas; esse é o único ciclo de vida de carteira documentado localmente. Eventual arquivamento/exclusão lógica da carteira ainda requer decisão própria. Operações/partidas permanecem imutáveis. Cofres e demais entidades de planejamento precisam de política individual para encerramento, arquivamento ou exclusão lógica. Se exclusão lógica vier a ser autorizada, tombstone durável e retenção seguem `RIC-ARQUITETURA-SINCRONIZACAO.md`; preservar o ID contábil histórico e não excluir fisicamente enquanto houver referências ou dispositivos autorizados que precisem da exclusão.
7. **Criação concorrente:** política remota para entidades criadas em dispositivos distintos continua pendente. Merge, aliases e redirecionamentos não fazem parte do escopo aprovado nesta etapa; qualquer substituição futura exige decisão explícita e rastreabilidade.
8. **Migração do legado remoto:** definir estratégia para operações sem outbox e IDs arbitrários desconhecidos antes do bootstrap de sincronização.

**Não decidido aqui:** UUID para cada conta, natureza normal dos saldos, tipos/campos SQL, tabela ou metadados remotos, algoritmo de sincronização/conflito e migração de dados. Aliases e merge estão fora do escopo aprovado nesta etapa.

## Referências consultadas

- `src/finance/domain.ts` — tipos, validação, estorno, projeção, materialização e fingerprint.
- `src/finance/ricLedger.ts` — IDs padrão, derivação das contas e regras de abertura, movimentos, transferências, reserva, cofre e ajuste.
- `src/finance/storage/ledgerRepository.ts` — persistência de carteiras, operações, partidas, outbox e snapshot.
- `src/finance/backup/snapshot.ts` — compatibilidade e validação dos IDs nas partidas e estornos.
- `AGENTS.md`, `README.md`, `RIC-ARQUITETURA-SINCRONIZACAO.md` e `RIC-MAPEAMENTO-LEDGER-SINCRONIZACAO.md`.
