'use strict';
const desktop = require('../core/desktop_tools');
const {executeAction} = require('../core/computer_control');
module.exports = ({ctx, add}) => {
    for (const spec of desktop.tools) {
        add(spec, async (args) => {
            const action = desktop.validateCall({function:{name:spec.function.name,arguments:JSON.stringify(args)}});
            if (!action || action.type === 'denied') throw new Error('Tham số desktop không hợp lệ.');
            const text = await executeAction(action, ctx);
            if (typeof text !== 'string' || !text.trim()) throw new Error('Không có kết quả thực thi.');
            // The existing desktop executor returns its own truthful terminal messages.
            return text;
        });
    }
};
