# RIC — Semântica contábil e interpretação dos saldos

**Status:** decisões de produto aprovadas pelo usuário após revisão da proposta RIC-9.5.2, com detalhes técnicos ainda pendentes. Este documento não declara que o RIC seja um sistema contábil formal ou completo. A formalização é documental; não alterou código, ledger, IndexedDB ou backup.

## Como distinguir evidência e proposta

- **Fato no código:** comportamento observado nos arquivos consultados.
- **Princípio contábil externo:** conceito de referência contábil, citado nas fontes ao final.
- **Inferência:** interpretação provável dos lançamentos, dependente do contexto financeiro/contábil ainda não modelado.
- **Recomendação:** proposta sujeita à aprovação do usuário.
- **Pendente:** decisão que não pode ser inferida com segurança do código.

## Decisões aprovadas

1. **Modelo C — híbrido operacional:** o ledger permanece a única fonte da verdade dos valores. Classificações e visões financeiras são derivadas das partidas; não se cria segunda fonte de saldos.
2. **Perímetro:** o RIC cobre controle financeiro pessoal e profissional e deverá oferecer visões Trabalho, Pessoal e Consolidado. O produto não deve ser apresentado como sistema contábil formal. Essas visões são direção aprovada, não funcionalidade já implementada.
3. **Saldo inicial:** posição inicial registrada; não é receita e não participa do resultado operacional do período.
4. **Ajuste de saldo:** conciliação ou correção de posição; não é receita nem despesa operacional. O motivo deve permanecer registrado.
5. **Saldos negativos:** preservar o valor e sinalizar para investigação; não zerar, ocultar ou corrigir automaticamente. A investigação deve distinguir casos legítimos de inconsistências, sem presumir a causa pelo sinal.
6. **Carteiras inativas:** permanecem no histórico e no total sob controle, mas ficam fora da disponibilidade para novas movimentações.
7. **Estornos:** reconhecer o efeito na data de registro do estorno; preservar a operação original e a relação explícita entre as duas. O período original não é reescrito.
8. **Reservas e cofres:** representam valores segregados do saldo livre. Total sob controle = livre + reservas + cofres, sem dupla contagem.

Essas decisões não aprovam natureza patrimonial definitiva para `opening-equity` ou `balance-adjustment-equity`, nem afirmam que as visões Trabalho/Pessoal já estejam disponíveis no código.

## 1. Fatos contábeis encontrados

`domain.ts` exige partidas com centavos inteiros positivos e soma de débitos igual à de créditos para cada moeda dentro de cada operação. `debit` e `credit` são os dois lados da partida; o tipo `Account` contém apenas `id` e `name` e não declara natureza contábil.

`reconstructBalances` agrega por conta e moeda usando `débitos - créditos`. O comentário do próprio código classifica essa saída como projeção técnica provisória e diz que não é saldo financeiro definitivo. O cálculo não conhece natureza da conta.

`ricLedger.ts` implementa operações em BRL. Os lançamentos abaixo reproduzem os fluxos encontrados; “+”/“−” no efeito financeiro significa aumento/redução do saldo da carteira/valor controlado. Quando uma natureza contábil é indicada, ela é uma hipótese de classificação baseada no uso, não um tipo persistido hoje.

Os painéis calculam carteira livre a partir de `wallet:<id>`. O valor reservado por carteira soma `reserve:<walletId>` e os `safe:<safeId>` dos cofres associados. O total mostrado é a soma do livre com esse reservado. Receita e despesa do período são calculadas por operações, localizando `income` a crédito e `expenses` a débito; estorno da operação original recebe sinal negativo nesse cálculo.

## 2. Inventário das contas

| Conta/ID atual | Função encontrada | Natureza possível (proposta, não definitiva) | Lados usados e interpretação proposta | Risco de saldo negativo e relações |
|---|---|---|---|---|
| Carteira livre — `wallet:<walletId>` | Valor não reservado associado à carteira. Recebe abertura/receita/transferência recebida/retirada de cofre/ajuste positivo; diminui com despesa/transferência enviada/reserva/depósito em cofre/ajuste negativo. | Ativo financeiro (caixa ou equivalente) é a hipótese operacional mais direta, se o valor for controlado pelo usuário. | Débito aumenta e crédito reduz sob hipótese de ativo. Saldo candidato: débitos menos créditos. | Fluxos atuais barram gasto/transferência/reserva acima do livre e ajuste que consumiria reservado. Negativo em histórico/importação pode sinalizar inconsistência ou operação não modelada, salvo se houver cheque especial/dívida explícita, que hoje não existe. Relaciona-se às contas de reserva/cofre e carteira-pai. |
| Reserva de carteira — `reserve:<walletId>` | Separação de valor reservado dentro da mesma carteira, fora do livre. | Subconta de ativo restrito/segregado, não passivo: a reserva é transferência interna e não cria obrigação perante terceiro. | Reserva: débito nesta conta; liberação: crédito. Hipótese de ativo: débito aumenta saldo reservado, crédito diminui. | O fluxo impede reservar acima do saldo livre e liberar acima do reservado. Saldo negativo sinaliza estorno, dado legado ou divergência; sua relação é com a conta livre da mesma carteira. |
| Cofre — `safe:<safeId>` | Valor separado para objetivo; cofre vincula uma carteira e pode vincular uma meta. | Subconta de ativo/valor reservado operacionalmente, distinta de `reserve:<walletId>`. Não é despesa por si só. | Depósito: débito no cofre e crédito na carteira livre. Retirada: débito na carteira e crédito no cofre. Sob hipótese de ativo, débito aumenta e crédito reduz o saldo do cofre. | O fluxo impede depósito acima do livre e retirada acima do saldo do cofre. Soma-se ao reservado mostrado para a carteira, mas não deve ser novamente somado ao total contábil de ativos se já incluído ali. Histórico depende do ID `safeId`. |
| Receita — `income` | Contrapartida de receita; crédito em lançamentos de receita. | Conta temporária de resultado, normalmente credora; depende de a receita atender à definição contábil aplicável. A categoria é detalhe, não conta. | Receita credita e aumenta receita acumulada; estorno debita e a reduz. Saldo proposto: créditos menos débitos. | Um saldo de período negativo pode ser legítimo se a reversão cair em período diferente da receita original. O código não implementa fechamento contábil de contas temporárias. |
| Despesa — `expenses` | Contrapartida de despesa; débito em lançamentos de despesa. | Conta temporária de resultado, normalmente devedora, se o evento satisfaz reconhecimento como despesa. | Despesa debita e aumenta despesa acumulada; estorno credita e reduz. Saldo proposto: débitos menos créditos. | Despesa líquida negativa em um período pode ser legítima por estorno de período anterior. Não interpretar como dinheiro disponível. |
| Contrapartida de abertura — `opening-equity` | Recebe crédito ao registrar posição inicial positiva da carteira. | A conta se comporta como crédito de contrapartida patrimonial/capital inicial, mas “equity” no ID não basta para concluir que representa patrimônio de uma entidade contábil específica. | Abertura credita a contrapartida; estorno debita. Saldo devedor/credor não é saldo de carteira. | Estorno pode produzir saldo devedor. A natureza e a entidade proprietária do patrimônio estão pendentes. |
| Contrapartida de ajuste — `balance-adjustment-equity` | Ajuste positivo credita esta conta; negativo debita. O ajuste não é contado como receita/despesa operacional. | Conta compensatória patrimonial/ajuste de abertura é hipótese possível; também pode ser conta técnica de conciliação. O código não registra origem econômica que permita escolher entre essas leituras. | Ajuste positivo: crédito; negativo: débito. Para hipótese patrimonial, crédito aumenta e débito reduz a contrapartida. Não deve alterar receita/despesa calculadas no RIC atual. | Pode ficar devedor ou credor conforme ajustes. Um saldo isolado não prova lucro/prejuízo; conta existe para equilibrar lançamento e requer relatório específico se for exposta. |

**Pendente:** definir a classificação formal das contrapartidas de abertura/ajuste e se haverá contas de passivo. O perímetro de produto (pessoal e profissional) está aprovado, mas não equivale a um perímetro contábil formal nem determina titularidade legal de ativos/passivos. O código atual não demonstra uma posição patrimonial completa.

## 3. Lançamentos implementados por tipo

Todos os valores são em centavos e os exemplos abaixo omitem moeda por concisão; os fluxos atuais escrevem `BRL`. Débitos/créditos listados são os lados reais do código, não uma sugestão de novo lançamento.

| Operação e partidas reais | Efeito no saldo financeiro exibido | Efeito no resultado financeiro |
|---|---|---|
| **Abertura positiva:** débito `wallet:<W>`; crédito `opening-equity`. | Livre de W aumenta; total sob controle aumenta pelo valor inicial. | Posição inicial, sem receita/despesa operacional e sem participação no resultado do período. |
| **Receita:** débito `wallet:<W>`; crédito `income`. | Livre e total aumentam. | Receita aumenta e resultado aumenta. |
| **Despesa:** débito `expenses`; crédito `wallet:<W>`. | Livre e total diminuem. | Despesa aumenta e resultado diminui. |
| **Transferência W1 → W2:** débito `wallet:<W2>`; crédito `wallet:<W1>`. | Livre de origem diminui e de destino aumenta pelo mesmo valor; total não muda. O código exige carteiras diferentes, ativas e saldo livre suficiente. | Sem efeito de receita/despesa. |
| **Reserva de capital:** débito `reserve:<W>`; crédito `wallet:<W>`. | Livre diminui e reservado aumenta; total livre + reservado não muda. | Sem efeito no resultado. |
| **Liberação de capital:** débito `wallet:<W>`; crédito `reserve:<W>`. | Livre aumenta e reservado diminui; total não muda. | Sem efeito no resultado. |
| **Depósito em cofre S:** débito `safe:<S>`; crédito `wallet:<W>`. | Livre diminui e reservado em cofres aumenta; total não muda. | Sem efeito no resultado. |
| **Retirada de cofre S:** débito `wallet:<W>`; crédito `safe:<S>`. | Livre aumenta e reservado em cofres diminui; total não muda. | Sem efeito no resultado. |
| **Ajuste positivo:** débito `wallet:<W>`; crédito `balance-adjustment-equity`. | Livre aumenta; total sob controle aumenta. Não consome reserva. | Conciliação/correção de posição; sem efeito na receita/despesa operacional do RIC. Motivo deve permanecer registrado. |
| **Ajuste negativo:** débito `balance-adjustment-equity`; crédito `wallet:<W>`. | Livre diminui; total sob controle diminui. O código rejeita redução acima do saldo livre, protegendo o reservado. | Conciliação/correção de posição; sem efeito na receita/despesa operacional do RIC. Motivo deve permanecer registrado. |

### Estorno

**Decisão aprovada:** reconhecer o efeito do estorno na data em que ele é registrado; não reescrever o período da operação original. **Fato no código:** estorno cria nova operação, copia todas as contas, moedas e valores e troca `debit` por `credit` e vice-versa. Não altera nem apaga a operação original; um original pode ter no máximo um estorno integral no repositório atual. Assim, cada tipo acima tem estorno com a mesma dupla de contas e lados invertidos:

| Tipo original | Efeito financeiro do estorno | Efeito no resultado |
|---|---|---|
| Abertura | Reduz/cancela o saldo inicial da carteira pelo valor estornado. | Nenhum efeito sobre receita/despesa. |
| Receita | Reduz o saldo da carteira. | Reduz receita; se a receita original estiver em outro período, receita do período do estorno pode ficar negativa. |
| Despesa | Aumenta o saldo da carteira. | Reduz despesa; pode aumentar o resultado do período do estorno mesmo que a despesa tenha ocorrido antes. |
| Transferência | Reverte os dois lados da transferência; efeito líquido total zero se considerada com a original. | Nenhum. |
| Reserva/liberação | Reverte os lados entre livre e `reserve:<W>`. | Nenhum. |
| Depósito/retirada de cofre | Reverte os lados entre livre e `safe:<S>`. | Nenhum. |
| Ajuste positivo/negativo | Reverte o saldo da carteira e a respectiva contrapartida. | Não altera receita/despesa operacional segundo as projeções atuais. |

O código não oferece no trecho analisado uma lógica de “estorno parcial”; não presumir que estorno seja edição, exclusão ou estorno de estorno.

## 4. Princípios externos e modelos comparados

### Princípios contábeis externos utilizados

**Princípio:** débito é o lado esquerdo e crédito o lado direito da conta/partida; aumento ou redução depende da natureza e do saldo normal. Em uma convenção geral, ativos e despesas aumentam a débito; passivos, patrimônio líquido e receitas aumentam a crédito. Isso é convenção para contas classificadas, não regra universal de que débito sempre aumenta dinheiro.

O [OpenStax, seção sobre equação contábil expandida e saldos normais](https://openstax.org/books/principles-financial-accounting/pages/3-1-describe-principles-assumptions-and-concepts-of-accounting-and-their-relationship-to-financial-statements) apresenta esses lados/saldos normais e observa que saldo contrário ao normal pode ser anormal, mas pode ter explicação transacional. A [Estrutura Conceitual do IFRS, capítulo 4](https://www.ifrs.org/content/dam/ifrs/publications/pdf-standards/english/2021/issued/part-a/conceptual-framework-for-financial-reporting.pdf#page=26) diferencia ativos, passivos e patrimônio ligados à posição financeira de receitas e despesas ligadas ao desempenho; define receita/despesa por mudanças em ativos/passivos que alteram o patrimônio, fora contribuições/distribuições de titulares. Essas referências fornecem princípios gerais, não classificam as contas específicas do RIC nem certificam conformidade do aplicativo.

### Comparação

| Modelo | Vantagens | Limitações e riscos | Impacto na sincronização |
|---|---|---|---|
| **A — Convenção contábil tradicional** | Classifica cada conta em ativo, passivo, patrimônio, receita ou despesa; permite saldo normal, balancete e, se domínio completo, demonstrações coerentes. | O RIC não tem catálogo/natureza persistidos; contas a pagar/receber são previsões até a baixa; passivos e perímetro de entidade contábil formal não estão modelados; ajuste/abertura têm contrapartidas simplificadas. Rotular hoje como contabilidade completa superafirmaria o que os dados representam. | Exige schema remoto de conta e versão de natureza; alterações de classificação podem afetar interpretações em todos os dispositivos. Precisa imutabilidade/versionamento de natureza. |
| **B — Modelo operacional financeiro** | Prioriza o que o produto controla: livre, reserva, cofres, receitas/despesas efetivadas e ajustes. Evita alegar demonstrações contábeis completas. | Não fornece, por si só, classificação formal de patrimônio ou balancete tradicional; critérios para distinguir negativos legítimos de inconsistências ainda precisam de definição e investigação contextual. | Mais simples para replicar projeções operacionais, mas sem uma semântica compartilhada de conta pode gerar diferenças de apresentação entre versões/dispositivos. |
| **C — Modelo híbrido** | Mantém partidas balanceadas e os IDs/fluxos atuais; associa a cada conta natureza contábil candidata e papel operacional, com projeções distintas para saldos contábeis, livre, reservado e resultado. | Requer definição explícita de catálogo/metadados e funções de projeção; risco de misturar “natureza contábil” com “disponibilidade”. Não deve retroclassificar histórico silenciosamente. | Mais robusto para sincronizar ledger e experiência do usuário se metadados forem versionados e consistentes; exige transportar/referenciar versão da semântica sem duplicar saldo no servidor. |

## 5. Regras de saldo propostas

As regras de perímetro, carteira inativa, saldos negativos e total/reservas abaixo são **decisões aprovadas**. As fórmulas são interpretações técnicas para orientar implementação futura, não descrição de funcionalidade nova já entregue. Todas as quantias devem continuar derivadas das partidas locais; nenhum saldo armazenado à parte deve se tornar fonte de verdade.

| Medida | Regra e decisão | Observações |
|---|---|---|
| Saldo contábil devedor/credor | Primeiro calcular movimentos líquidos por conta e moeda. Para natureza de saldo devedor, `débito − crédito`; para natureza credora, `crédito − débito`. Manter sinal e lado normal distintos. | É impossível escolher regra correta para conta desconhecida sem classificar sua natureza. Não somar moedas distintas. |
| Saldo financeiro de carteira | Projeção de `wallet:<W>`: débito menos crédito, sob a convenção operacional atual de ativo. | Saldo livre. Preservar e sinalizar resultado negativo para investigação; não truncar em zero. |
| Saldo reservado | Soma, por moeda, de `reserve:<W>` e saldos de cofres `safe:<S>` vinculados a W, mantendo os sinais derivados das partidas. | Valor segregado do livre. Negativos permanecem visíveis/sinalizados e entram com seu sinal no cálculo, sujeitos a investigação; não duplicar na composição do total. |
| Saldo de cofre | Débito menos crédito de `safe:<S>`, por moeda. | Parte de reservado, não uma segunda carteira nem uma despesa. Meta não altera o saldo contábil. |
| Receita acumulada | Créditos menos débitos em `income`, no período selecionado, considerando estornos no período pela data da operação de estorno. | Métrica atual lê operações e reconhece o estorno pelo original; confirmar filtro de datas e relatório histórico em uma futura etapa de implementação. |
| Despesa acumulada | Débitos menos créditos em `expenses`, no período. | Estorno pode creditar despesas e deixar valor líquido do período negativo. Não confundir com saída de caixa daquele mesmo período. |
| Resultado líquido | Receita acumulada menos despesa acumulada, para o mesmo período e moeda. | Métrica operacional de resultado com receita/despesa efetivadas; não inclui abertura, transferência, reserva, cofre ou ajuste. |
| Total sob controle | Saldo livre + reserva da carteira + saldos dos cofres associados, por moeda; inclui carteiras ativas e inativas. Exclui previsões pendentes e contrapartidas. | Decisão aprovada. O painel já soma livre e reservado, com o reservado composto por reserva + cofres. Não adicionar os cofres uma segunda vez. |
| Saldo disponível | Soma do saldo livre das carteiras ativas elegíveis para novas movimentações, por moeda. Reservas/cofres não são disponíveis; carteiras inativas também não são disponíveis. | Decisão aprovada. **Diferença atual:** o código calcula `totalFree` sobre todas as carteiras, inclusive inativas; portanto a visão agregada atual não aplica por completo a regra de disponibilidade aprovada. |

### `debit - credit` como projeção universal?

**Fato:** a projeção atual universal é `debit - credit`; ela é usada em verificações de saldo livre, reserva, cofre e ajuste. Essa regra funciona como convenção provisória para as contas operacionais de ativos usadas nesses fluxos.

**Recomendação compatível com a decisão aprovada:** preservar a soma bruta por lado como projeção técnica de movimentos, mas não tratá-la como saldo apresentado universal. Uma projeção semântica futura deve usar natureza por conta: `D-C` para natureza devedora e `C-D` para natureza credora, com colunas/labels preservando o lado original. Métricas operacionais (livre/reservado/resultado) devem ser funções de domínio separadas que leem as mesmas partidas e não duplicam persistência. A natureza definitiva das contrapartidas de abertura/ajuste continua pendente.

### Negativo legítimo versus inconsistência

- Receita/despesa de **um período** pode ser negativa por estorno registrado nesse período de uma operação anterior; esse valor representa reversão reconhecida na data do estorno, não reescrita do período original nem saldo de caixa negativo.
- Uma conta patrimonial pode ter saldo fora do lado normal por transação válida (ex.: adiantamento/overdraft), mas somente se a natureza e a operação correspondente forem modeladas. O RIC atual não registra passivo de cheque especial nem regra de crédito; não tratar saldo negativo de carteira como overdraft implicitamente.
- **Decisão aprovada:** preservar e sinalizar carteira livre, reserva ou cofre negativos; não zerar, ocultar ou corrigir automaticamente. Esses valores não são produzidos pelos fluxos normais atuais, mas podem ter explicação legítima ou decorrer de dados incompletos/inconsistentes/regra antiga. Investigar o encadeamento das operações, incluindo estornos, antes de classificar. O código atual ainda não implementa esse diagnóstico visível.
- `opening-equity` e `balance-adjustment-equity` podem exibir saldo de qualquer lado após lançamentos e estornos; sem semântica aprovada, não classificar isso automaticamente como erro nem como lucro.
- Desbalanceamento entre débito/crédito dentro de uma moeda é inconsistência estrutural e já é rejeitado pela validação de cada operação.

## 6. Integridade e compatibilidade

### Preservar histórico e estornos

- Não editar partidas confirmadas para trocar sua natureza/ID. Estorno continua operação nova com inversão exata e referência ao original.
- Uma nova classificação de conta não altera o lado, valor, moeda ou conta registrados. Metadados semânticos devem ser versionados, com regra para interpretar histórico e sem aplicar mudança retroativa silenciosa.
- Classificação de conta desconhecida deve produzir estado “não classificada”/diagnóstico (proposta) e manter suas partidas; não descartar nem impedir leitura do snapshot.
- Validações mais estritas podem valer para **novas operações**, usando contas conhecidas e transições permitidas, sem rejeitar/restaurar registros legados que antes eram aceitos. Exceções devem permanecer visíveis e não ser convertidas automaticamente.

### Backup schema 4

**Fato:** snapshot schema 4 armazena `accountId` como texto na operação e na partida materializada; exige que as partidas correspondam às operações e que estornos invertam lado mantendo conta, moeda e valor. Não há catálogo de contas separado no snapshot.

**Recomendação:** manter esse formato inalterado nesta decisão. Se um catálogo futuro for adicionado, fazê-lo de forma aditiva ou fornecer compatibilidade de leitura para backups schema 4. Nunca usar a importação de um nome/natureza nova para reescrever partidas antigas sem confirmação e mecanismo de reversão.

### Evitar dupla contagem de reserva/cofre

Reserva e cofre são representados por transferência entre contas de ativo operacional: a partida de crédito reduz livre na mesma medida em que o débito aumenta reservado/cofre. Assim:

```text
total controlado = carteira livre + reserva da carteira + saldos dos cofres
```

Não somar também uma segunda noção de “valor reservado” proveniente do objeto `Safe`, nem adicionar novamente os saldos de `safe:<id>` depois de já agregados no `reserved`. Cofres e metas descrevem alocação; partidas continuam sendo a única fonte dos valores. Metas não criam saldo.

## 7. Recomendação

**Decisão aprovada:** adotar o **Modelo C, híbrido operacional**, mantendo o ledger como única fonte da verdade dos valores. A proposta abaixo detalha uma forma de documentar essa decisão, mas não descreve implementação concluída.

1. Manter o ledger de partidas balanceadas como única fonte dos valores.
2. Preservar os identificadores históricos de contas; classificações são interpretação derivada e não substituem as partidas.
3. Separar visões operacionais de saldo livre, reservado, total sob controle e disponibilidade da visão de resultado operacional.
4. O perímetro de produto aprovado é pessoal e profissional, com visões Trabalho, Pessoal e Consolidado. A distinção entre Trabalho/Pessoal depende de informação de classificação ainda inexistente nos campos financeiros atuais; não inferir essa separação por nome, descrição ou categoria sem decisão.
5. Saldo inicial e ajuste não entram no resultado operacional. Para `opening-equity` e `balance-adjustment-equity`, manter o ID e o papel atual sem atribuir natureza patrimonial definitiva.
6. Preservar e sinalizar saldos negativos sem correção automática. Determinar legitimidade por contexto e operações relacionadas; não equiparar todo negativo a erro nem admitir overdraft implicitamente.
7. Reconhecer estorno na sua data, mantendo original intacto. Valores de receita/despesa do período podem ficar negativos quando o estorno recai em período posterior.
8. Incluir carteiras inativas no total sob controle, excluí-las da disponibilidade e evitar dupla contagem de reservas/cofres.
9. Não apresentar o produto como livro contábil formal/completo nem como balanço patrimonial/demonstrações completos.
10. Tratar contas históricas desconhecidas de forma legível; validação mais estrita só para novas operações após definição técnica, sem rejeitar ou reescrever o histórico.

**Justificativa:** o Modelo C preserva os fluxos e dados existentes, atende à necessidade operacional aprovada e cria caminho para semântica consistente na sincronização. Princípios tradicionais podem orientar a interpretação das contas quando apropriado, mas a aplicação não é um sistema contábil formal e não contém base para afirmar que produz demonstrações contábeis completas.

## 8. Decisões pendentes de aprovação

1. Definir como classificar operações no eixo Trabalho/Pessoal/Consolidado. Os registros atuais não têm campo explícito para essa dimensão; a visão Consolidado precisa somar os dois eixos sem duplicação.
2. Definir a semântica patrimonial de `opening-equity` e `balance-adjustment-equity` sem alterar seus IDs nem o tratamento operacional já aprovado.
3. Definir critérios/UX para investigar saldo negativo e distinguir caso legítimo (incluindo evento de período posterior) de inconsistência, sem correção automática.
4. Definir saldo normal e apresentação contábil das contas se vier a existir catálogo; esta proposta não autoriza naturezas patrimoniais definitivas.
5. Definir suporte a moedas além de BRL e sua agregação; valores de moedas diferentes não podem ser somados sem regra de conversão aprovada.
6. Definir se relatórios futuros permanecem métricas operacionais ou incluem visões contábeis auxiliares, sem apresentar sistema ou demonstrações como formais/completos.
7. Implementar futuramente o fluxo aprovado para novas escritas com IDs desconhecidos: cadastro explícito e validação da origem/referência, sem inferência por nome e sem comprometer leitura, exportação ou restauração do legado. A interface e os critérios operacionais detalhados ainda não existem.
8. Converter as decisões aprovadas em mudanças de produto/código apenas em etapa futura autorizada. Atualmente, carteira inativa ainda entra na soma agregada de `totalFree`, e o código não apresenta um aviso específico para saldos negativos.

## 9. Fontes consultadas

- Código local: `src/finance/domain.ts`, `src/finance/ricLedger.ts`, `src/finance/storage/ledgerRepository.ts`, `src/finance/backup/snapshot.ts` e projeções em `src/finance/ric/RicApp.tsx`.
- Documentação local: `AGENTS.md`, `README.md`, `RIC-ARQUITETURA-SINCRONIZACAO.md`, `RIC-MAPEAMENTO-LEDGER-SINCRONIZACAO.md` e `RIC-MODELO-IDENTIDADE-CONTAS.md`.
- OpenStax, *Principles of Accounting, Volume 1: Financial Accounting*, seção 3.1, saldos normais e equação contábil expandida: [openstax.org](https://openstax.org/books/principles-financial-accounting/pages/3-1-describe-principles-assumptions-and-concepts-of-accounting-and-their-relationship-to-financial-statements).
- IFRS Foundation, *Conceptual Framework for Financial Reporting*, capítulo 4, elementos das demonstrações e definições de ativo, passivo, patrimônio, receita e despesa: [PDF oficial](https://www.ifrs.org/content/dam/ifrs/publications/pdf-standards/english/2021/issued/part-a/conceptual-framework-for-financial-reporting.pdf#page=26); [página oficial da Estrutura Conceitual](https://www.ifrs.org/issued-standards/list-of-standards/conceptual-framework/).

As fontes externas dão os princípios gerais; as classificações sugeridas para as contas do RIC são inferências/recomendações específicas e aguardam aprovação.
