import { useEffect } from 'react';

export function RulesModal({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="rules-overlay"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="rules-modal" role="dialog" aria-label="规则说明">
        <div className="rules-header">
          <h2 className="panel-title" style={{ margin: 0 }}>新手规则说明（大白话版）</h2>
          <button className="btn btn-sm btn-ghost" onClick={onClose}>关闭 (Esc)</button>
        </div>

        <div className="rules-body">
          <p className="rules-p"><strong>一句话玩法：</strong>一桌子人里藏着几个“狼人”，其他人都是好人。晚上狼人偷偷刀人，白天大家说话讨论、投票把狼人投出去。<strong>狼人杀光一边好人就赢；好人把所有狼人找出来投掉就赢。</strong></p>

          <h3>1. 好人有两种职业（神职）加平民</h3>
          <ul className="rules-ul">
            <li><strong>狼人</strong>：晚上睁眼，几个狼一起商量刀一名非狼玩家（不能刀狼队友，也不能自刀）。白天装作普通人，隐藏身份、带节奏让别人互投。</li>
            <li><strong>预言家</strong>（神职）：晚上可以查验一名存活玩家，知道他是<strong>好人</strong>还是<strong>狼人</strong>（俗称“金水”=好人，“查杀”=狼人）。可以跳出来告诉大家你的验人结果，带大家投狼。</li>
            <li><strong>女巫</strong>（神职）：手里有 <strong>1 瓶解药 + 1 瓶毒药</strong>，整局各只能用一次。<br/>
              - 解药：把今晚被刀的人救活。注意：<strong>不能自救</strong>（自己被刀了救不了自己）。<br/>
              - 毒药：毒死一名你怀疑的玩家。<br/>
              - 重要：同一晚解药和毒药<strong>只能二选一</strong>，用了其中一瓶当晚就不能用另一瓶。解药用掉以后，后面晚上就不再告诉你谁被刀了。<br/>
              - 女巫提交任一选择后，这一晚马上结算进入天亮，想清楚再点。
            </li>
            <li><strong>猎人</strong>（神职，9 人局有，6 人局没有）：被狼刀死、或者被投票放逐出局时，可以<strong>开枪带走一个人</strong>（也可以放弃不开枪）。例外：如果是<strong>被女巫毒死</strong>的，不能开枪。</li>
            <li><strong>平民</strong>：没有特殊技能，不靠技能靠脑子——认真听每个人说的话，找逻辑漏洞，投票把狼投出去。</li>
          </ul>

          <h3>2. 一局是怎么流转的</h3>
          <ol className="rules-ol">
            <li><strong>天黑</strong>：屏幕变暗。依次是狼人行动（你是狼还能看到专属“狼队密语”，可以和队友打字商量刀谁）→ 预言家验人 → 女巫用药（死人身份只对本人可见）。</li>
            <li><strong>天亮公布死讯</strong>：屏幕变亮，公布昨晚谁死了（几号出局）。<strong>只公布号码，不公布死因</strong>——不告诉你他是被狼刀的还是被毒死的，这要靠你自己猜！</li>
            <li><strong>白天发言</strong>：活着的人按座位号从小到大轮流正式发言一次（轮到你时下方输入框写字点发表）。正式发言期间你也可以在下方发“插话”和全场交流。之后有一段<strong>自由讨论</strong>时间，大家可以自由聊、追问、对质，也可以问公孙胜规则。</li>
            <li><strong>投票放逐</strong>：讨论完点座位选一个人投票（也可弃票）。投票期间互相看不见别人投给谁，所有人投完后<strong>统一亮票型</strong>。</li>
            <li><strong>平票怎么办</strong>：如果最高票有好几个人一样多，他们进入 <strong>PK</strong>——平票的几个人再各说一段话拉票，然后其他人（候选者自己不能再投）重新投一次。如果还是平票、或者大家全弃票，就是<strong>平安日</strong>：今天没人出局，直接天黑进入下一夜。</li>
            <li><strong>遗言规则</strong>：只有<strong>第 1 天</strong>出局的人有遗言（首夜死的、第一天白天被放逐的、以及第 1 天被猎人开枪带走的都能最后说一段话）。<strong>从第 2 天开始，出局的人直接离场，没有遗言</strong>，出局后你进入“灵魂观战”，只能看不能说话。</li>
          </ol>

          <h3>3. 怎么才算赢（屠边规则）</h3>
          <ul className="rules-ul">
            <li><strong>好人赢</strong>：所有狼人都出局（被投票放逐或被猎人带走等）。</li>
            <li><strong>狼人赢（屠边）</strong>：把所有<strong>平民</strong>都杀光，或者把所有<strong>神职</strong>（预言家、女巫、猎人）都杀光，狼人就赢——不需要把好人全杀完。</li>
            <li>如果同一次结算双方条件同时满足（比如最后一瓶毒毒死了最后一匹狼），<strong>判好人赢</strong>。</li>
          </ul>

          <h3>4. 座位上的“宋江、李逵”代表身份吗？</h3>
          <p className="rules-p">不代表！梁山名号只是随机外号皮肤——<strong>李逵可能是好人也可能是狼，宋江也一样</strong>，和底牌完全随机组合。大厅和牌桌上也不标谁是真人谁是 AI，凭发言猜人心就好。</p>

          <h3>5. 听发言听不懂？这几个黑话帮你看懂</h3>
          <ul className="rules-ul">
            <li><strong>金水 / 查杀</strong>：预言家报验人结果，“给某人金水”= 他是好人，“给他查杀”= 他是狼人。</li>
            <li><strong>悍跳</strong>：狼人假装自己是预言家（或神职），跳身份骗人、报假验人。</li>
            <li><strong>表水</strong>：被大家怀疑的人解释“我为什么像好人、不是狼”，洗清自己。</li>
            <li><strong>站边 / 站谁</strong>：场上有两个人都自称预言家，你更相信哪一个、支持他带队。</li>
            <li><strong>归票 / 冲票</strong>：号召大家统一投某个目标。</li>
          </ul>

          <p className="rules-p" style={{ color: '#e8c87e' }}>小提示：对局中如果临时有疑问，在底部操作面板点「问公孙胜」输入问题（比如“猎人被毒能开枪吗”），法官公孙胜会直接用大白话回答你。</p>
        </div>

        <div className="modal-actions" style={{ marginTop: 14 }}>
          <button className="btn btn-primary" onClick={onClose}>明白了，继续游戏</button>
        </div>
      </div>
    </div>
  );
}
