type Row={name:string,count:number}
export  function Table( {rows}:{rows:Row[]} ){return <table><tbody>{rows.map(row=><tr key={row.name}><td>{row.name}</td><td>{row.count>10?"many":row.count===0?"none":row.count}</td></tr>)}</tbody></table>}
