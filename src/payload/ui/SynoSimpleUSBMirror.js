(function () {
    Ext.define('SYNO.SDS.SynoSimpleUSBMirror.Instance', {
        extend: 'SYNO.SDS.AppInstance',
        appWindowName: 'SYNO.SDS.SynoSimpleUSBMirror.MainWindow'
    });

    Ext.define('SYNO.SDS.SynoSimpleUSBMirror.MainWindow', {
        extend: 'SYNO.SDS.AppWindow',
        constructor: function (config) {
            this.callParent([Ext.apply({
                title: 'SynoSimpleUSBMirror',
                width: 1000,
                height: 660,
                minWidth: 560,
                minHeight: 420,
                layout: 'fit',
                resizable: true,
                maximizable: true,
                items: [{
                    xtype: 'container',
                    autoEl: {
                        tag: 'iframe',
                        src: '/webman/3rdparty/synosimpleusbmirror/index.cgi',
                        title: 'SynoSimpleUSBMirror',
                        style: 'border:0;display:block;width:100%;height:100%'
                    }
                }]
            }, config)]);
        }
    });
}());
