'use strict';
module.exports = ({ctx, add, definition}) => {
const string = {type:'string'};
    if(ctx.clarifySpeech) add(definition('clarify_speech','Hỏi lại một cụm từ nhận diện giọng nói không rõ nghĩa. heard phải nguyên văn từ yêu cầu; choices là 2 hoặc 3 cách hiểu gần đúng. Không thực thi yêu cầu khi chưa xác nhận.',{heard:string,choices:{type:'array',items:string,minItems:2,maxItems:3}}),ctx.clarifySpeech);
    if (ctx.recallMemory) add(definition('recall_memory','Đọc bộ nhớ dài hạn của cậu chủ và BEN. Bắt buộc tra cứu khi người dùng hỏi dữ kiện riêng đã lưu mà ngữ cảnh chưa đủ, trước khi kết luận không biết hoặc không nhớ. Dùng truy vấn chứa thực thể và thông tin cần tìm. Không dùng cho kiến thức chung hoặc tóm tắt hội thoại đã có. Chỉ đọc.',{query:string}),ctx.recallMemory,{readOnly:true});
    if (ctx.getTime) add(definition('get_time','Lấy ngày, giờ và múi giờ hiện tại của máy tính.'),ctx.getTime,{readOnly:true});
    const discovered = new Map((ctx.mcpCapabilities || []).map(t=>[t.name,t.execute]));
    const readFile = discovered.get("read_text_file") || ctx.readFile;
    const listDirectory = discovered.get("list_directory") || ctx.listDirectory;
    const writeFile = discovered.get("write_file") || ctx.writeFile;
    if (readFile) add(definition('read_text_file','Đọc file văn bản trong thư mục dự án.',{path:string}),readFile,{readOnly:true});
    if (listDirectory) add(definition('list_directory','Liệt kê file và thư mục trong dự án.',{path:string}),listDirectory,{readOnly:true});
    if (writeFile) add(definition('write_file','Tạo file văn bản mới trong dự án; không ghi đè hoặc ghi vào memory/.',{path:string,content:string}),writeFile);
};
