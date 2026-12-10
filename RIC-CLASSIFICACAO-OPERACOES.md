# RIC — Classificação financeira das operações

**Estado:** decisões de produto e requisitos técnicos conceituais aprovados conforme as seções 2, 11 e 12; detalhes de implementação permanecem pendentes. Documento conceitual. Não implementa classificação, altera ledger, IndexedDB ou backup, nem autoriza sincronização.

## 1. Convenções de leitura

- **Decisão aprovada:** escolha expressamente tomada pelo usuário.
- **Fato documental/de código:** comportamento descrito nos documentos-base ou no código já registrado neles. Não é uma proposta de alteração.
- **Recomendação:** sugestão para decisão futura; não aprovada.
- **Pendente:** escolha que permanece com o usuário.

Os termos `TRABALHO` e `PESSOAL` são os únicos valores definitivos. **Não classificada** é um estado de ausência temporária, não uma terceira classificação.

## 2. Decisão aprovada e limites

**Aprovado:** a classificação é atribuída à operação financeira. Não pertence à carteira ou à conta.

Consequências aprovadas:

- A mesma carteira pode receber operações `TRABALHO` e `PESSOAL`.
- Nome de carteira, conta, banco, estabelecimento, categoria ou descrição não permite inferir a finalidade.
- Classificação não altera valor, moeda, partidas, lados, saldo, identidade da operação nem IDs de contas.
- As visões desejadas são Trabalho, Pessoal e Consolidado. Consolidado inclui cada operação elegível uma única vez, sem duplicação por classificação.
- A classificação é uma dimensão de leitura da operação, não receita/despesa e não uma segunda fonte de saldos.
- Uma operação pode ser registrada como **Não classificada**, sem bloqueio. É possível classificá-la depois; a alteração deve manter histórico rastreável dos valores anterior e novo.
- Nenhuma classificação é inferida automaticamente. Uma operação revertida herda a classificação da original, e não pode receber classificação independente divergente.
- Cada operação tem uma única classificação. Parcelas economicamente distintas com finalidades diferentes são operações separadas; não há classificação por partida ou linha.
- Transferências entre carteiras, reservas e movimentações de cofres ficam fora dos resultados Trabalho/Pessoal e são apresentadas separadamente como movimentações internas.
- A previsão de pagar/receber não é operação efetiva. A classificação é atribuída à operação efetiva na confirmação da liquidação, sem herança automática da previsão.
- A classificação inicial é atributo da operação, separado das partidas `entries`. Os únicos valores classificados são `TRABALHO` e `PESSOAL`; operação histórica sem o atributo é **Não classificada**.
- Mudança posterior não reescreve a operação nem as partidas: gera evento conceitual `OPERATION_CLASSIFICATION_CHANGED`, com registro local atômico da nova classificação e do evento correspondente na outbox.

Esta decisão formaliza o perímetro já aprovado de visões Trabalho, Pessoal e Consolidado. Não significa que classificação ou essas visões estejam implementadas.

## 3. Base documental e fatos observados

Os documentos de semântica financeira estabelecem que receitas e despesas compõem o resultado; transferências, reservas e movimentos de cofre são transferências internas; abertura é posição inicial; ajuste concilia posição sem se tornar receita ou despesa; estorno produz efeito na data em que é registrado e preserva a operação original. Previsões não baixadas não alteram saldo nem resultado. A baixa associa uma previsão a uma operação financeira efetivada. Metas são planejamento, e seu progresso deriva de cofres vinculados.

O ledger atual não tem dimensão explícita Trabalho/Pessoal. Operações confirmadas são append-only; partidas são balanceadas por moeda; estornos mantêm referência à operação original. Contas previstas, metas e cofres pertencem ao estado de planejamento, e não devem ser confundidos com uma nova movimentação financeira enquanto não houver baixa/movimento efetivo.

O snapshot de backup é schema 4; backups antigos não têm classificação. A sincronização multidispositivo é futura e não está implementada. Os documentos-base exigem preservar identidade, partidas, vínculo de estorno e histórico sem inferir significado por nomes.

## 4. Princípios de gestão financeira de referência

As orientações do Sebrae são usadas como referência geral de organização financeira, adaptadas ao público do RIC. Elas recomendam separar registros pessoais e profissionais, registrar entradas e saídas com regularidade, acompanhar o fluxo de caixa, planejar retiradas e proteger recursos necessários à continuidade da atividade. Também distinguem saldo disponível em caixa de lucro ou prejuízo: disponibilidade em uma data, isoladamente, não determina o resultado operacional. Consulte [Sebrae — separação das finanças pessoais e empresariais](https://meuatendimento.sebrae.com.br/sites/PortalSebrae/ufs/ms/artigos/aprenda-a-separar-as-contas-pessoais-e-as-contas-da-empresa%2C97007b0c4b82c710VgnVCM100000d701210aRCRD), [Sebrae — fluxo de caixa](https://meuatendimento.sebrae.com.br/sites/PortalSebrae/artigos/fluxo-de-caixa-o-que-e-e-como-implantar%2Cb29e438af1c92410VgnVCM100000b272010aRCRD) e [Sebrae — capital de giro](https://meuatendimento.sebrae.com.br/sites/PortalSebrae/artigos/artigosFinancas/o-que-e-e-como-funciona-o-capital-de-giro%2Ca4c8e8da69133410VgnVCM1000003b74010aRCRD).

No RIC, “Trabalho” e “Pessoal” descrevem a finalidade informada para cada operação, inclusive para motoristas autônomos e profissionais sem empresa formal. A separação é gerencial: não exige CNPJ, conta PJ, pró-labore formal ou estrutura empresarial. Uma carteira pode conter operações das duas finalidades e não é usada como substituto dessa classificação.

Essas orientações gerais não substituem orientação contábil, tributária ou jurídica específica. O RIC não conclui, apenas pela classificação, titularidade legal, natureza fiscal ou tratamento formal de remuneração.

## 5. Tratamento conceitual por tipo

“Não se aplica” abaixo significa que a classificação não deve transformar uma transferência interna, posição inicial ou ajuste em desempenho. Isso não impede que uma visão de movimentação, se definida, apresente o evento como contexto.

| Tipo | Tratamento conceitual da classificação | Observações |
|---|---|---|
| Receita | Atribuída à operação individual que reconhece a receita. | Não inferir pela carteira ou origem aparente do crédito. Integra Receita e Resultado na visão correspondente. |
| Despesa | Atribuída à operação individual que reconhece a despesa. | Não inferir pela carteira, estabelecimento ou categoria. Integra Despesa e Resultado na visão correspondente. |
| Transferência entre carteiras | Não integra os resultados Trabalho/Pessoal; é apresentada em seção separada de movimentações internas. | Uma única operação; não é receita/despesa. A apresentação não altera partidas ou saldos. |
| Reserva e liberação de reserva | Não integram os resultados Trabalho/Pessoal; são apresentadas em seção separada de movimentações internas. | Movem saldo livre e reservado; não são despesa/receita. |
| Depósito e retirada de cofre | Não integram os resultados Trabalho/Pessoal; são apresentadas em seção separada de movimentações internas. | Movem valor entre carteira e cofre; não são despesa/receita nem contribuição econômica à meta. |
| Ajuste de saldo | Não se aplica como desempenho; é conciliação/correção de posição. | Preservar motivo e operação. Não classificar como receita/despesa para fechar diferença. |
| Abertura de saldo | Não se aplica como desempenho; representa posição inicial. | Não é receita do período. A visão de posição inicial é separada do resultado. |
| Estorno/reversão vinculada à operação original | Herda a classificação da operação original. | A data do estorno é a data do efeito. Original permanece intacta. Correção da classificação original deve ser explícita e rastreável; a reversão não recebe classificação divergente própria. |
| Operação compensatória independente | Recebe classificação própria, conforme sua finalidade econômica. Não herda automaticamente a classificação de outra operação. | A operação independente não altera a identidade ou a classificação de operações anteriores. |
| Liquidação de conta a pagar/receber | A classificação é atribuída à operação efetiva no momento da confirmação; a previsão não recebe classificação de operação realizada. | A baixa gera despesa ou receita normal e relaciona previsão e operação na mesma transação. Não herdar classificação da previsão. |
| Operações relacionadas a metas e planejamento | Metas, orçamentos e previsões em aberto não recebem classificação de operação financeira por si sós. Depósito/retirada em cofre segue o tratamento acima. | Quando há gasto ou receita efetivos relacionados a um plano, classifica-se a operação financeira individual. Não classificar o progresso planejado como desempenho realizado. |

Transferências, reservas e cofres são exibidos na seção de movimentações internas, fora dos resultados Trabalho/Pessoal. Essa separação visual não altera lançamentos, saldos ou valores do ledger.

### Retiradas e aportes entre finalidades

Quando houver transferência financeira real de recursos acumulados no Trabalho para uso Pessoal, ela é apresentada como **retirada** na seção própria de retiradas e aportes. Não é despesa operacional do Trabalho nem nova receita operacional Pessoal. Quando houver transferência financeira real de recursos Pessoais para a atividade de Trabalho, ela é apresentada como **aporte de origem pessoal**, sem ser receita operacional do Trabalho. Ambas preservam a movimentação efetiva e as partidas existentes; essa apresentação não cria novo tipo definitivo de operação ou classificação.

Só se registra essa movimentação quando ela ocorreu de fato entre carteiras/contas ou valores de finalidades distintas. Se não houve transferência real, não se cria transferência fictícia para produzir uma classificação ou aparência de separação. O tratamento conceitual não reclassifica retroativamente partidas nem altera identidade de operações existentes. Critérios de conciliação para movimentos entre finalidades sem transferência real continuam pendentes.

### Capital de giro

Capital de giro representa recursos necessários para manter a atividade profissional funcionando, inclusive diante de compromissos e recebimentos futuros. Não é receita, despesa ou lucro. Deve aparecer separado do dinheiro livre para retirada; sua movimentação não altera o resultado operacional. Planejar retirada requer considerar compromissos profissionais previstos e preservar recursos necessários à continuidade da atividade.

Essa leitura respeita a distinção atual entre saldo total sob controle, saldo livre e saldo reservado. A reserva de carteira e os cofres existentes são movimentações entre contas e não se tornam automaticamente uma medida ou conta de capital de giro. Como calcular e apresentar capital de giro no RIC permanece pendente.

## 6. Operações sem classificação

**Decisão aprovada:** novas operações podem ser registradas sem classificação, que será apresentada como **Não classificada**. A ausência não bloqueia o registro. Uma operação já registrada pode ser classificada posteriormente; cada alteração deve preservar histórico rastreável da classificação anterior e da nova. É proibido inferir classificação automaticamente.

| Alternativa | Lançamento rápido | Relatórios Trabalho/Pessoal | Consolidado | Sincronização futura | Backups e operações históricas |
|---|---|---|---|---|---|
| Exigir classificação em toda nova operação | Acrescenta uma escolha obrigatória antes de confirmar; pode aumentar fricção em operações simples. | Segmentos cobrem novas operações, se a validação for aplicada uniformemente. | Inclui cada operação uma vez. | A classificação acompanha a operação; ainda é preciso tratar versões antigas e conflitos. | Operações históricas permanecem sem classificação. Schema 4 continua sem campo; qualquer compatibilidade futura precisa preservar backups antigos. |
| Permitir operação temporariamente não classificada | Mais rápido; evita bloquear lançamento quando a finalidade não estiver clara. | Cada segmento deve mostrar claramente o montante não classificado, sem atribuí-lo a Trabalho ou Pessoal. | Pode mostrar todas as operações elegíveis sem classificação retroativa. | Estado sem classificação precisa ser representável e sincronizado; conflitos com classificação posterior não podem sumir silenciosamente. | Natural para o histórico schema 4; permite preservar integralmente o ledger antigo e expor lacunas nos relatórios. |
| Permitir classificação posterior com histórico da alteração | Lançamento pode ser rápido e a classificação pode ser concluída depois; exige um fluxo de revisão visível. | Até a classificação, deve aparecer como não classificada; depois, muda de segmento conforme regra de data ainda pendente. | Continua incluindo a operação uma vez, antes e depois da classificação. | Alteração precisa ser representável, ordenável e rastreável entre dispositivos, com conflito explícito. | Não exige reescrever operação/partidas; exige preservar alteração em formato compatível futuro. Backups schema 4 continuam legíveis sem essa informação. |

As alternativas da tabela ficam registradas como análise histórica, mas somente a possibilidade de ausência temporária e classificação posterior rastreável está aprovada. A exigência de classificação em toda nova operação não foi adotada. A seção 11 distingue decisões de produto aprovadas dos detalhes técnicos ainda pendentes.

## 7. Operações de finalidade mista

Uma operação pode reunir valores relacionados a Trabalho e Pessoal. O tratamento precisa preservar a identidade, o equilíbrio e a auditabilidade do ledger.

| Abordagem | Vantagens e impactos | Limites e riscos |
|---|---|---|
| Uma classificação única por operação | Modelo simples; operação, estorno e relatório mantêm uma única identidade e um único valor. | Não representa proporções de finalidade distintas. Forçar um dos valores pode distorcer visões segmentadas. |
| Dividir em operações distintas | Cada finalidade tem identidade e classificação próprias; relatórios segmentados são diretos. | Pode exigir dividir a transação real em duas operações balanceadas, com IDs, confirmações e possíveis referências separados. Um estorno/correção deve preservar vínculos corretos; não se deve duplicar a movimentação real nem introduzir diferença de valores. |
| Ratear por partidas ou linhas | Pode representar parcelas de finalidade dentro de uma única operação. | Muda o nível da classificação, requer regras de rateio e reconciliação, e afeta validação, relatórios e reversões parciais. A classificação por partida não foi aprovada e não deve ser presumida. |

**Decisão aprovada:** cada operação possui uma única classificação (`TRABALHO` ou `PESSOAL`). Não se divide a classificação entre partidas ou linhas da mesma operação. Quando parcelas economicamente distintas tiverem finalidades diferentes, elas devem ser registradas como operações separadas, preservando o valor e a natureza econômica de cada parcela e sem duplicar o total econômico.

Qualquer alternativa escolhida deve assegurar que Consolidado conte o montante econômico uma única vez e que estornos revertam exatamente as operações/parcelas às quais se referem, sem reescrever o original.

## 8. Estornos e correções

**Regra aprovada:** o estorno produz efeito na data em que é registrado; a operação original permanece intacta e relacionada. A classificação não pode mudar essa regra nem retroagir o resultado ao período original.

Alternativas consideradas para a classificação do estorno:

1. **Herdar a classificação original.** Mantém receita/despesa e estorno na mesma visão; a relação de reversão não depende de uma escolha repetida.
2. **Receber classificação própria.** Dá liberdade para atribuir outra finalidade, mas pode fazer o segmento da operação original não se compensar e exige cuidado ao explicar a divergência nos relatórios.
3. **Exigir fluxo explícito de correção quando houver divergência.** Preserva a classificação herdada como padrão conceitual e cria um ato rastreável para corrigir uma classificação original equivocada, sem alterar a operação original.

**Decisão aprovada:** a reversão herda a classificação da operação original e não recebe classificação independente divergente. A operação original permanece inalterada. Se sua classificação estiver incorreta, a correção é explícita e rastreável, preservando o histórico da classificação anterior e da nova por `OPERATION_CLASSIFICATION_CHANGED`. Detalhes de implementação desse evento continuam pendentes; ele não altera o caráter append-only das operações financeiras nem substitui correção financeira por edição destrutiva.

## 9. Histórico existente e compatibilidade

- Não inferir `TRABALHO` ou `PESSOAL` para operações históricas com base em descrição, conta, carteira, estabelecimento, categoria, data ou padrão de uso.
- Não reescrever operações, partidas, IDs, valores ou datas históricas para acrescentar classificação.
- Operações sem classificação existentes permanecem utilizáveis no Consolidado, uma vez definida a elegibilidade dos registros históricos. Não exigir classificação retroativa para mostrar o Consolidado.
- Exibir explicitamente operações e montantes não classificados nos relatórios segmentados, sem atribuí-los implicitamente a Trabalho ou Pessoal.
- Preservar backups schema 4 e criptografia B.2.2. Esta proposta não altera envelope, schema, validação ou chave. Backups antigos sem classificação não podem perder validade.
- Não alterar IndexedDB versão 4 nem criar migração nesta etapa. Uma decisão de persistência/representação fica para etapa autorizada futura.
- Operações de demonstração/históricas continuam sujeitas às regras existentes para suas referências; classificação não é motivo para removê-las, transformá-las ou incluí-las silenciosamente em relatório operacional.

## 10. Relatórios e visões

As visões são filtros/projeções sobre operações elegíveis e partidas existentes; não são novos lançamentos.

| Visão/conceito | Definição conceitual |
|---|---|
| Trabalho | Apresenta receitas profissionais efetivas, despesas profissionais efetivas e resultado profissional (receitas menos despesas). Movimentações internas e retiradas/aportes aparecem em seções próprias. Capital de giro e disponibilidade ficam separados do resultado e do dinheiro livre para retirada. |
| Pessoal | Apresenta receitas pessoais efetivas, despesas pessoais efetivas e resultado pessoal (receitas menos despesas). Retiradas recebidas e aportes pessoais enviados aparecem em seção própria, sem serem contabilizados como nova receita operacional. |
| Consolidado | Reúne operações elegíveis de Trabalho, Pessoal e não classificadas, cada identidade uma só vez. Valores não classificados aparecem em seção identificada. Movimentações internas e retiradas/aportes aparecem separadamente; não se somam como receitas/despesas adicionais nem se duplicam valores transferidos entre finalidades. |
| Não classificado | Operações elegíveis sem valor `TRABALHO` ou `PESSOAL`, identificadas explicitamente. É estado de informação incompleta, não terceira finalidade. |

### Período e reconhecimento

- Relatórios de resultado usam a data efetiva da operação financeira. Para pagamento/recebimento de previsão, é a data em que a operação efetiva é confirmada; a data em que a previsão foi criada não substitui essa data.
- Previsões em aberto não integram resultado realizado. A baixa cria a operação e atualiza a previsão atomicamente, conforme regra existente.
- Estornos entram no resultado na data em que são registrados e mantêm vínculo com a operação original, que permanece intacta.
- Relatórios de fluxo de caixa consideram entradas e saídas financeiras efetivamente ocorridas no período. Transferências internas são mostradas separadamente e não se tornam receitas/despesas por aparecerem no fluxo.
- Resultado operacional, fluxo de caixa, saldo disponível, saldo reservado e capital de giro são medidas distintas. Saldo disponível é posição de recursos em determinado momento, não prova isolada de lucro ou prejuízo.

As orientações do Sebrae recomendam acompanhamento frequente do caixa e planejamento das retiradas para não comprometer o funcionamento da atividade. No RIC, isso é princípio gerencial; frequência, alertas, fórmulas ou limites não são definidos nesta etapa.

Os relatórios devem manter conceitos distintos:

- **Receita:** evento de receita reconhecido pelo ledger.
- **Despesa:** evento de despesa reconhecido pelo ledger.
- **Resultado:** receitas menos despesas no recorte, com estornos considerados na data em que foram registrados.
- **Transferência:** movimento entre carteiras, sem receita/despesa e sem efeito no resultado consolidado.
- **Movimentação de reserva/cofre:** segregação ou liberação de valor, sem desempenho e sem dupla contagem do total sob controle.
- **Ajuste de saldo:** correção/conciliação de posição, fora de receita, despesa e resultado operacional.
- **Posição inicial:** valor de abertura, fora de receita, despesa e resultado do período.
- **Retirada/aporte entre finalidades:** movimentação real entre recursos de Trabalho e Pessoal; apresentada separadamente, fora de receitas/despesas operacionais e sem dupla contagem no Consolidado.
- **Capital de giro:** recursos de continuidade operacional, apresentados à parte de receita, despesa, lucro, saldo livre para retirada e saldo reservado.

Critérios técnicos de elegibilidade de registros históricos e demonstrações, e apresentação/cálculo do capital de giro, permanecem pendentes. Nenhum filtro pode converter movimentação de dinheiro em desempenho financeiro.

## 11. Contrato conceitual da classificação e sincronização futura

### Atributo e reconstrução da classificação atual

- A classificação inicial é atributo do registro da operação, fora de `entries`. Não é valor de partida, conta ou saldo. Operações antigas sem o campo são interpretadas como **Não classificadas** sem reescrita ou inferência.
- A classificação atual é reconstruída começando pelo valor da operação (`TRABALHO`, `PESSOAL` ou ausente) e aplicando, em ordem causal válida, os eventos aceitos `OPERATION_CLASSIFICATION_CHANGED` para aquela operação. Um evento só atualiza a projeção se sua classificação anterior corresponder ao valor efetivo imediatamente anterior; eventos conflitantes permanecem no histórico, mas não substituem a projeção até resolução explícita.
- O estado reconstruído é uma projeção do atributo da operação e de seu histórico de alterações. O ledger e as partidas continuam sendo a única fonte dos valores financeiros.

### Evento `OPERATION_CLASSIFICATION_CHANGED`

O evento conceitual registra a alteração sem editar a operação financeira ou as partidas. Deve identificar a operação e conter classificação anterior (inclusive ausência/`Não classificada`), nova classificação (`TRABALHO` ou `PESSOAL`), motivo, data da alteração e dispositivo de origem. Identidade do evento, sequência por dispositivo e chave idempotente seguem o envelope geral de sincronização. Não se fixa aqui nome de campo, tabela, API, versão de payload ou schema.

Localmente, salvar a classificação atualizada e inserir o evento correspondente na outbox ocorre atomicamente: ambos são confirmados ou nenhum é. Reenvio do mesmo evento com identidade e conteúdo idênticos é idempotente; reutilizar identidade/chave com conteúdo diferente é conflito de integridade. O evento integra o contrato de sincronização já definido para outbox, sequência por dispositivo, push/pull e cursores.

### Concorrência, ordem e idempotência

- O servidor preserva todos os eventos válidos de alteração em histórico append-only, inclusive os que entram em conflito com a projeção atual; não descarta um evento concorrente nem aplica “última gravação vence” silenciosamente.
- A sequência monotônica do dispositivo ordena seus próprios eventos. Lacunas impedem aplicar fora de ordem os eventos posteriores daquela sequência; o cliente retém/reenvia conforme o contrato de cursor.
- Para alterações concorrentes da mesma operação, o servidor serializa a verificação e aplicação contra a classificação anterior declarada. A primeira alteração compatível com a projeção corrente pode atualizar a projeção. Outra alteração baseada no mesmo valor anterior é preservada como conflito explícito e não sobrescreve a primeira.
- Conflito é reconhecido de forma idempotente no transporte, mas exige resolução explícita para mudar a classificação efetiva. A resolução é uma nova alteração rastreável, baseada no valor efetivo corrente, referenciando os eventos conflitantes e registrando a escolha do usuário, data e dispositivo; não se apaga nem se altera o evento conflitante anterior.
- Pull armazena evento e seu resultado de aplicação/conflito localmente de forma atômica antes de avançar o cursor. Retries não duplicam histórico nem pulam lacunas. A ordenação entre dispositivos concorrentes é a ordem de processamento do servidor para validar a projeção; divergências são explícitas, não inferidas por relógio local.

O fluxo conceitual de apresentação e resolução de conflitos está especificado em `RIC-ARQUITETURA-SINCRONIZACAO.md`, seção 6.1. A implementação da interface e as regras de domínio para opções ainda não aprovadas permanecem pendentes, assim como a decisão sobre permitir que uma operação classificada volte a **Não classificada**. Não se define schema/API nem mecanismo de persistência nesta etapa.

### Herança de classificação em reversões

Uma reversão vinculada não possui classificação independente. Sua classificação efetiva é resolvida pela operação original vinculada, considerando a classificação inicial e todas as alterações aceitas dessa operação. Assim, uma reversão criada depois de uma correção anterior obtém a classificação corrigida. Correções posteriores da classificação da operação original também se refletem na classificação efetiva de suas reversões vinculadas, sem editar suas operações ou partidas. Uma operação compensatória independente, sem vínculo de reversão, recebe classificação própria conforme sua finalidade econômica.

### Compatibilidade e invariantes

- O campo ausente em operações históricas mantém compatibilidade com ledger atual e backup schema 4; importar legado não gera classificação ou evento retroativo.
- Alterações classificatórias não alteram valores, moeda, partidas, lados, saldos, IDs de contas, identidade financeira ou resultado financeiro por si sós.
- Operações financeiras e partidas confirmadas continuam append-only. Correções financeiras continuam sendo operações compensatórias; evento classificatório corrige apenas o atributo de classificação.
- Falha de sincronização não apaga a classificação local nem o evento pendente na outbox.

## 12. Decisões e status

| Decisão | Alternativas | Impacto | Recomendação | Status |
|---|---|---|---|---|
| Eixo de classificação | Carteira/conta; operação; linha/partida | Define precisão das visões e risco de classificar incorretamente movimentos em carteiras de uso misto. | Classificar operação, conforme decisão explícita. | **Aprovada:** operação; Trabalho/Pessoal/Consolidado; sem inferência por nome; sem efeito contábil. |
| Valores definitivos | `TRABALHO`, `PESSOAL`; valores adicionais | Valores adicionais expandiriam o domínio. | Usar somente os dois valores avaliados; ausência, se admitida, é estado sem valor. | **Aprovada:** não inventar outras categorias definitivas. |
| Classificação ausente e posterior | Obrigatória; temporariamente ausente; classificação posterior rastreável | Afeta rapidez, cobertura dos relatórios e sincronização; não pode impedir o registro. | Permitir ausência explícita e classificação posterior com histórico anterior/novo. | **Aprovada** como regra de produto; detalhes técnicos de histórico/sincronização pendentes. |
| Finalidade mista | Uma classificação única; operações separadas; rateio por partidas/linhas | Afeta granularidade, balanceamento, identidade, estornos e totalização. | Uma classificação por operação; operações separadas para parcelas econômicas distintas. | **Aprovada:** sem rateio por partida/linha; preservar natureza e valores. |
| Classificação do estorno | Herdar original; própria; divergência com correção explícita | Afeta compensação por visão e rastreabilidade sem reescrever data/original. | Herdar original; correção da original explícita e rastreável. | **Aprovada**; detalhes técnicos da trilha de correção pendentes. Data do estorno e original intacta também aprovadas. |
| Movimentações internas em relatórios | Incluir no resultado segmentado; seção separada | Afeta visibilidade de fluxo sem alterar resultado. | Apresentar transferências, reservas e cofres em seção separada. | **Aprovada:** fora dos resultados Trabalho/Pessoal; sem alterar ledger. |
| Classificação da baixa de previsão | Atribuir na baixa; herdar de previsão | Afeta consistência entre planejamento e operação efetiva. | Classificar a operação no momento da confirmação, sem herança automática; manter baixa atômica. | **Aprovada.** |
| Retiradas e aportes entre finalidades | Tratar como receita/despesa; apresentar como movimentação real em seção própria | Classificação incorreta distorce resultado e pode duplicar fluxo. | Apresentar retirada/aporte real separadamente, sem receita/despesa e sem transferência fictícia. | **Aprovada** conceitualmente; conciliação de casos sem transferência real pendente. |
| Capital de giro | Misturar ao resultado/disponibilidade; apresentar como necessidade/recursos operacionais à parte | Pode confundir capacidade de retirada com lucro ou saldo livre. | Separar capital de giro do resultado, saldo livre e reservado; considerar compromissos ao planejar retirada. | **Aprovada** conceitualmente; cálculo e apresentação pendentes. |
| Período e reconhecimento | Data de previsão; data efetiva; data do registro de estorno | Afeta período do resultado e do fluxo de caixa. | Usar data efetiva; previsão aberta fica fora do realizado; estorno conta na data de registro. | **Aprovada** conceitualmente, respeitando atomicidade existente. |
| Elegibilidade do Consolidado e período dos relatórios | Incluir/excluir tipos técnicos, demonstrações, compensações e classificar por data efetiva/registro | Define comparabilidade e evita duplicação ou retroatividade. | Contar cada operação elegível uma vez e respeitar data de reconhecimento já aprovada para estorno. | **Pendente** para o conjunto exato e regras de corte. |
| Representação técnica e implementação das alterações sincronizadas | Persistência local e remota, serialização de conflitos e detalhes do protocolo ainda a definir | Afeta histórico, concorrência, compatibilidade e convergência de dispositivos. | Implementar futuramente o evento conceitual `OPERATION_CLASSIFICATION_CHANGED`, histórico append-only, outbox atômica e conflitos explícitos. | **Decisão conceitual aprovada**; schema, API, implementação e validação da UX de conflito pendentes. |

Permanecem pendentes: schema/API e implementação da classificação e do evento; implementação da UX de conflitos especificada na arquitetura; se classificação pode retornar a Não classificada; critérios técnicos de elegibilidade de registros históricos e demonstrações; regras de conciliação para movimentações entre finalidades que não correspondam a transferências reais; e detalhes de apresentação e cálculo do capital de giro. Essas pendências não suspendem as decisões conceituais aprovadas acima.

## 13. Referências

- `AGENTS.md`
- `README.md`
- `RIC-SEMANTICA-CONTABIL-SALDOS.md`
- `RIC-MAPEAMENTO-LEDGER-SINCRONIZACAO.md`
- `RIC-ARQUITETURA-SINCRONIZACAO.md`
- `RIC-CONTRATO-CATALOGO-CONTAS.md`
- Sebrae, [Aprenda a separar as contas pessoais e as contas da empresa](https://meuatendimento.sebrae.com.br/sites/PortalSebrae/ufs/ms/artigos/aprenda-a-separar-as-contas-pessoais-e-as-contas-da-empresa%2C97007b0c4b82c710VgnVCM100000d701210aRCRD).
- Sebrae, [O que é o fluxo de caixa e como aplicá-lo no seu negócio](https://meuatendimento.sebrae.com.br/sites/PortalSebrae/artigos/fluxo-de-caixa-o-que-e-e-como-implantar%2Cb29e438af1c92410VgnVCM100000b272010aRCRD).
- Sebrae, [Capital de giro: aprenda o que é e como fazer](https://meuatendimento.sebrae.com.br/sites/PortalSebrae/artigos/artigosFinancas/o-que-e-e-como-funciona-o-capital-de-giro%2Ca4c8e8da69133410VgnVCM1000003b74010aRCRD).
